import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import {
  resolveUnifiedSessionFile,
  taskIdOfUnifiedSession,
  unifiedSessionMissingMessage,
  type ExportSessionsInput,
} from "./session-export.js";

/**
 * `review-pi export --html`：把统一检视会话 JSONL 包装成单个离线 HTML 回放页。
 *
 * 页面内嵌 gzip + base64 的**原始 JSONL 字节**（不重排、不裁剪）；浏览器打开后
 * 懒解压用于时间线回放、原始 JSON 行查看与「导出 session JSONL」。模板来自
 * `assets/session-replay.html`，生成时不引入任何外部脚本 / 网络资源。
 *
 * 文件名只保留 taskId：`{taskId}_session.html`（内嵌页面导出 JSONL 时下载同名
 * stem 的 `.jsonl`）。缺省输出到统一会话同目录；`--path <dir>` 改为写到该目录
 * （同名覆盖），返回最终 HTML 绝对路径。
 */
export interface ExportSessionHtmlInput {
  readonly cwd: string;
  readonly taskId?: string;
  readonly tasksDir?: string;
  readonly configTasksDir?: string | null;
  /** 输出目录（相对 cwd）；缺席 = 与统一会话 JSONL 同目录 */
  readonly destPath?: string;
}

export interface ExportSessionHtmlResult {
  /** 源统一会话 JSONL（绝对路径） */
  readonly source: string;
  /** 生成的单文件 HTML（绝对路径） */
  readonly output: string;
  /** 输出目录（仅 `--path` 时出现） */
  readonly copiedTo?: string;
}

const TEMPLATE_PATH = fileURLToPath(new URL("../../assets/session-replay.html", import.meta.url));
const EMBED_PLACEHOLDER = "/*__SESSION_EMBED__*/";

export async function exportSessionHtml(
  input: ExportSessionHtmlInput,
): Promise<ExportSessionHtmlResult> {
  const lookup: ExportSessionsInput = {
    cwd: input.cwd,
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    ...(input.tasksDir !== undefined ? { tasksDir: input.tasksDir } : {}),
    ...(input.configTasksDir !== undefined ? { configTasksDir: input.configTasksDir } : {}),
  };
  const source = await resolveUnifiedSessionFile(lookup);
  if (source === undefined) {
    throw new Error(unifiedSessionMissingMessage());
  }

  const rawText = await readFile(source, "utf8");
  const template = await readFile(TEMPLATE_PATH, "utf8");
  if (!template.includes(EMBED_PLACEHOLDER)) {
    throw new Error(`HTML 回放模板缺少内嵌占位符：${TEMPLATE_PATH}`);
  }

  const taskId = taskIdOfUnifiedSession(rawText, source, input.taskId);
  const stem = taskId !== undefined ? `${taskId}_session` : "session";
  const htmlName = `${stem}.html`;
  const embed = {
    file: `${stem}.jsonl`,
    label: taskId !== undefined ? `检视会话 · ${taskId}` : "检视会话",
    rawGz: gzipSync(Buffer.from(rawText, "utf8"), { level: 9 }).toString("base64"),
  };
  // JSON.stringify 不转义 `<`；统一转成 <，避免会话文本里的 </script> 截断脚本。
  const embedJson = JSON.stringify(embed).replace(/</g, "\\u003c");
  const html = template.replace(EMBED_PLACEHOLDER, () => embedJson);

  let output = join(dirname(source), htmlName);
  let copiedTo: string | undefined;
  if (input.destPath !== undefined) {
    copiedTo = resolve(input.cwd, input.destPath);
    await mkdir(copiedTo, { recursive: true });
    output = join(copiedTo, htmlName);
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, html, "utf8");
  return {
    source,
    output,
    ...(copiedTo !== undefined ? { copiedTo } : {}),
  };
}
