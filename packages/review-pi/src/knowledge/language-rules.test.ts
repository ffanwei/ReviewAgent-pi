import { describe, expect, test } from "vitest";

import {
  astLanguageOf,
  buildLanguageRulesText,
} from "./language-rules.js";

describe("astLanguageOf：扩展名 → 语言", () => {
  test("6 种支持的语言", () => {
    expect(astLanguageOf("src/A.java")).toBe("java");
    expect(astLanguageOf("web/src/a.tsx")).toBe("typescript");
    expect(astLanguageOf("web/src/a.js")).toBe("typescript");
    expect(astLanguageOf("service/a.py")).toBe("python");
    expect(astLanguageOf("service/a.go")).toBe("go");
    expect(astLanguageOf("native/a.cpp")).toBe("cpp");
    expect(astLanguageOf("native/a.h")).toBe("cpp");
    expect(astLanguageOf("core/src/lib.rs")).toBe("rust");
  });

  test("大小写、Windows 分隔符与不支持的类型", () => {
    expect(astLanguageOf("src\\A.JAVA")).toBe("java");
    expect(astLanguageOf("README.md")).toBeUndefined();
    expect(astLanguageOf("Makefile")).toBeUndefined();
    expect(astLanguageOf(".gitignore")).toBeUndefined();
  });
});

describe("buildLanguageRulesText：按文件分组", () => {
  test("单语言：带 <rules for> 与 repo 约束", () => {
    const text = buildLanguageRulesText(["src/A.java"], "repo");
    expect(text).toContain("以下是与本组文件语言相关的缺陷检查清单。");
    expect(text).toContain('<rules for="src/A.java">');
    expect(text).toContain("#### 空值与契约");
    expect(text).not.toContain("#### 可变默认值");
  });

  test("混合语言：按语言分块，块内路径排序", () => {
    const text = buildLanguageRulesText(
      ["web/b.ts", "src/B.java", "web/a.ts", "README.md"],
      "mr",
    );
    expect(text).toBeDefined();
    const javaIndex = text?.indexOf('<rules for="src/B.java">') ?? -1;
    const tsIndex = text?.indexOf('<rules for="web/a.ts, web/b.ts">') ?? -1;
    expect(javaIndex).toBeGreaterThan(-1);
    expect(tsIndex).toBeGreaterThan(javaIndex);
    expect(text).toContain("以下是与本次变更文件语言相关的缺陷检查清单。");
    expect(text).toContain("只把清单用于本次新增/修改行");
  });

  test("无支持语言 / 空集合 → undefined", () => {
    expect(buildLanguageRulesText(["README.md"], "repo")).toBeUndefined();
    expect(buildLanguageRulesText([], "repo")).toBeUndefined();
  });

  test("java 与 cpp 共用 h 扩展名时按 cpp 处理", () => {
    const text = buildLanguageRulesText(["native/a.h"], "repo");
    expect(text).toContain('<rules for="native/a.h">');
    expect(text).toContain("#### 资源与所有权");
  });

  test("Rust 注入新增规则块；TS / Python 已同步 OCR 条目", () => {
    const rust = buildLanguageRulesText(["core/src/lib.rs"], "mr", "precision-neutral-scope");
    expect(rust).toContain('<rules for="core/src/lib.rs">');
    expect(rust).toContain("#### 所有权与生命周期");
    expect(rust).toContain("#### unsafe 边界");
    expect(rust).toContain("#### 宏与元编程");
    const ts = buildLanguageRulesText(["web/src/a.tsx"], "mr", "precision-neutral-scope");
    expect(ts).toContain("#### 代码质量");
    expect(ts).toContain("禁止使用 var");
    expect(ts).toContain("#### 死代码与拼写");
    expect(ts).toContain("React.memo");
    const py = buildLanguageRulesText(["service/a.py"], "mr", "precision-neutral-scope");
    expect(py).toContain("#### 死代码与拼写");
    expect(py).toContain(".pyi 存根文件");
    expect(py).toContain("from err");
    expect(py).toContain("#### 异常");
    expect(py).toContain("#### 安全");
    const go = buildLanguageRulesText(["service/main.go"], "mr", "precision-neutral-scope");
    expect(go).toContain("#### 定时器与资源");
    expect(go).toContain("#### 测试与检视范围");
    expect(go).toContain("rows.Err");
    const java = buildLanguageRulesText(["src/Main.java"], "mr", "precision-neutral-scope");
    expect(java).toContain("#### 死代码与拼写");
    expect(java).toContain("不安全的延迟初始化");
  });

  test("默认 C++ 清单已同步 OCR 规则；broad 变体只换 MR 前言", () => {
    const defaultText = buildLanguageRulesText(["native/a.cpp"], "mr");
    const broadText = buildLanguageRulesText(["native/a.cpp"], "mr", "precision-broad-scope");
    expect(defaultText).toBeDefined();
    expect(broadText).toBeDefined();
    expect(defaultText).toContain("命中真实缺陷才产出候选，不要为了覆盖清单而报风格、命名、拼写、注释类问题。");
    expect(defaultText).toContain("#### STL 容器与算法");
    expect(defaultText).toContain("#### 死代码与拼写");
    expect(defaultText).toContain("free 后未将指针置空");

    expect(broadText).toContain("以下是与本次变更文件语言相关的检查清单。");
    expect(broadText).toContain("清单中的条目均可作为候选方向");
    expect(broadText).not.toContain("命中真实缺陷才产出候选");
    for (const heading of [
      "#### 资源与所有权",
      "#### 字符串与内存安全",
      "#### const 正确性与 auto",
      "#### STL 容器与算法",
      "#### 死代码与拼写",
      "#### 并发",
      "#### 性能",
    ]) {
      expect(broadText).toContain(heading);
    }
    expect(broadText).toContain("unique_ptr/shared_ptr/weak_ptr");
    expect(broadText).toContain("free 后未将指针置空");
    expect(broadText).toContain("strncpy/strncat/snprintf");
    expect(broadText).toContain("声明处拼写错误");
    // 非 cpp 语言在 broad 变体下仍用原清单
    const mixed = buildLanguageRulesText(["src/A.java", "native/a.cpp"], "mr", "precision-broad-scope");
    expect(mixed).toContain("#### 空值与契约");
    // repo 模式不使用放宽后的 MR 前言
    const repoBroad = buildLanguageRulesText(["native/a.cpp"], "repo", "precision-broad-scope");
    expect(repoBroad).toContain("以下是与本组文件语言相关的缺陷检查清单。");
    expect(repoBroad).not.toContain("清单中的条目均可作为候选方向");
  });

  test("precision-neutral-scope：使用 OCR 同步 C++ 清单与中性前言（不禁止、不列举鼓励）", () => {
    const neutral = buildLanguageRulesText(
      ["native/a.cpp"],
      "mr",
      "precision-neutral-scope",
    );
    expect(neutral).toBeDefined();
    expect(neutral).toContain("以下是与本次变更文件语言相关的检查清单，供检视参考。");
    expect(neutral).toContain("只在有本次 diff 证据支撑时产出候选。");
    expect(neutral).not.toContain("清单中的条目均可作为候选方向");
    expect(neutral).not.toContain("不要为了覆盖清单而报风格、命名、拼写、注释类问题");
    expect(neutral).toContain("#### 死代码与拼写");
    expect(neutral).toContain("#### STL 容器与算法");
    expect(neutral).toContain("free 后未将指针置空");
    const repoNeutral = buildLanguageRulesText(["native/a.cpp"], "repo", "precision-neutral-scope");
    expect(repoNeutral).toContain("以下是与本组文件语言相关的缺陷检查清单。");
  });
});
