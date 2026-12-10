import { describe, expect, test } from "vitest";

import {
  checkTaskId,
  PREFERRED_TASKS_ROOT,
  resolveTasksRoot,
  taskDirPath,
  TASK_ID_MAX_CHARS,
} from "./tasks-dir.js";

describe("resolveTasksRoot：缺省根（ADR-0137）", () => {
  test("Windows 读 USERPROFILE、POSIX 读 HOME（/opt 不可用时）", () => {
    expect(
      resolveTasksRoot({
        env: { USERPROFILE: "C:\\Users\\Li" },
        platform: "win32",
      }),
    ).toBe("C:\\Users\\Li\\.PiAgent\\tasks");
    expect(
      resolveTasksRoot({
        env: { HOME: "/home/li" },
        platform: "linux",
        preferredRootAvailable: false,
      }),
    ).toBe("/home/li/.PiAgent/tasks");
  });

  test("POSIX 上 /opt 可用 → /opt/review-pi/tasks；Windows 恒回 home", () => {
    expect(
      resolveTasksRoot({
        env: { HOME: "/home/li" },
        platform: "linux",
        preferredRootAvailable: true,
      }),
    ).toBe(PREFERRED_TASKS_ROOT);
    // Windows 不探测 /opt；注入值也不能越过平台门槛
    expect(
      resolveTasksRoot({
        env: { USERPROFILE: "C:\\Users\\Li" },
        platform: "win32",
        preferredRootAvailable: true,
      }),
    ).toBe("C:\\Users\\Li\\.PiAgent\\tasks");
  });

  test("--tasks-dir 相对路径按 cwd 解析，且不碰 home / /opt", () => {
    expect(
      resolveTasksRoot({
        tasksDir: "sandbox/tasks",
        cwd: "C:\\work",
        env: {},
        platform: "win32",
        preferredRootAvailable: true,
      }),
    ).toBe("C:\\work\\sandbox\\tasks");
    expect(
      resolveTasksRoot({
        tasksDir: "/tmp/tasks",
        cwd: "/work",
        env: {},
        platform: "linux",
        preferredRootAvailable: true,
      }),
    ).toBe("/tmp/tasks");
  });

  test("配置 tasksDir：低于旗标、高于 /opt 与 home；相对路径按 cwd 解析", () => {
    expect(
      resolveTasksRoot({
        configTasksDir: "/srv/review/tasks",
        cwd: "/work",
        env: { HOME: "/home/li" },
        platform: "linux",
        preferredRootAvailable: true,
      }),
    ).toBe("/srv/review/tasks");
    expect(
      resolveTasksRoot({
        tasksDir: "/tmp/flag",
        configTasksDir: "/srv/review/tasks",
        cwd: "/work",
        env: { HOME: "/home/li" },
        platform: "linux",
        preferredRootAvailable: true,
      }),
    ).toBe("/tmp/flag");
    expect(
      resolveTasksRoot({
        configTasksDir: "relative/tasks",
        cwd: "/work",
        env: { HOME: "/home/li" },
        platform: "linux",
        preferredRootAvailable: true,
      }),
    ).toBe("/work/relative/tasks");
  });

  test("配置 tasksDir 为 null / 空白 = 不参与（回落缺省根）", () => {
    expect(
      resolveTasksRoot({
        configTasksDir: null,
        env: { HOME: "/home/li" },
        platform: "linux",
        preferredRootAvailable: true,
      }),
    ).toBe(PREFERRED_TASKS_ROOT);
    expect(
      resolveTasksRoot({
        configTasksDir: "   ",
        env: { HOME: "/home/li" },
        platform: "linux",
        preferredRootAvailable: false,
      }),
    ).toBe("/home/li/.PiAgent/tasks");
  });

  test("home 为空且 /opt 不可用 = fail fast（提示 --tasks-dir，不猜路径）", () => {
    expect(() =>
      resolveTasksRoot({ env: {}, platform: "linux", preferredRootAvailable: false }),
    ).toThrow(/--tasks-dir/);
    expect(() =>
      resolveTasksRoot({
        env: { USERPROFILE: "  " },
        platform: "win32",
      }),
    ).toThrow(/--tasks-dir/);
  });
});

describe("taskDirPath：tasks 根 + 单段 taskId", () => {
  test("拼接即落盘根（其下仍是 runs/ + audit/）", () => {
    expect(taskDirPath("C:\\Users\\Li\\.PiAgent\\tasks", "VUL4J-38")).toBe(
      "C:\\Users\\Li\\.PiAgent\\tasks\\VUL4J-38",
    );
  });
});

describe("checkTaskId：单段目录名校验", () => {
  test("常见形态通过（含中文与空格）", () => {
    for (const raw of ["VUL4J-38", "mr_1234", "review.2026-11-03", "登录超时修复", "sp 1"]) {
      expect(checkTaskId(raw)).toEqual({ ok: true, taskId: raw });
    }
  });

  test("首尾空白被 trim", () => {
    expect(checkTaskId("  t-1  ")).toEqual({ ok: true, taskId: "t-1" });
  });

  test("空串 / 纯空白 = 拒绝", () => {
    for (const raw of ["", "   "]) {
      expect(checkTaskId(raw)).toMatchObject({ ok: false });
    }
  });

  test("超长 = 拒绝", () => {
    const long = "a".repeat(TASK_ID_MAX_CHARS + 1);
    expect(checkTaskId(long)).toMatchObject({ ok: false, message: expect.stringContaining("at most") });
  });

  test("路径拐弯一律拒绝", () => {
    for (const raw of [".", "..", "../x", "a/b", "a\\b", "C:\\abs", "C:x", "/abs", "..\\x"]) {
      expect(checkTaskId(raw)).toMatchObject({ ok: false });
    }
  });

  test("隐藏目录名（前导点）= 拒绝", () => {
    expect(checkTaskId(".cache")).toMatchObject({ ok: false, message: expect.stringContaining('"') });
  });

  test("控制字符与 Windows 非法字符 = 拒绝", () => {
    for (const raw of ["a\u0000b", "a\nb", "a<b", "a>b", "a:b", "a|b", "a?b", "a*b", 'a"b']) {
      expect(checkTaskId(raw)).toMatchObject({ ok: false });
    }
  });

  test("Windows 保留设备名 = 拒绝（大小写不敏感、带扩展名同样拒绝）", () => {
    for (const raw of ["CON", "con", "nul", "COM1", "lpt9", "con.txt", "aux.log"]) {
      expect(checkTaskId(raw)).toMatchObject({ ok: false, message: expect.stringContaining("reserved") });
    }
    // 只是前缀相似不算保留名
    expect(checkTaskId("console")).toEqual({ ok: true, taskId: "console" });
  });

  test("尾随点 = 拒绝（Windows 会静默裁掉）", () => {
    expect(checkTaskId("task.")).toMatchObject({ ok: false });
  });

  test("首尾空格被 trim 后合法（空格不进入目录名）", () => {
    expect(checkTaskId("task ")).toEqual({ ok: true, taskId: "task" });
  });
});
