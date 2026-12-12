import { AsyncLocalStorage } from "node:async_hooks";

/**
 * 运行日志的分片 / 分组作用域（B-02）。
 *
 * 问题：所有分片 / 全仓组并发执行时，stderr 汇入同一个 `review-pi.log`，
 * 行按到达顺序交错，事后只能靠 `[sN/M]` 前缀猜归属。
 *
 * 做法：执行器在开始一片 / 一组前进入一个独立异步作用域，并给出该作用域
 * 自己的日志文件（分片 = `<shard runDir>/review-pi.log`，全仓组 =
 * `<group runsRoot>/review-pi.log`）。CLI 的日志 tee 在写文件时读取当前
 * 作用域：落在作用域内的行只写该作用域文件，作用域外的行（调度、汇总、
 * 跨片错误、收尾账本）留在顶层 `review-pi.log`。
 *
 * 边界：
 * - 作用域只影响**文件落点**；stderr 仍原样输出，终端体验不变；
 * - 本模块不认识 CLI / 日志实现，只提供 AsyncLocalStorage 的读写；
 * - 未进入作用域时 `currentLogScope()` 返回 `undefined`，行为与旧版一致。
 */

/** 作用域独立日志文件名（与顶层运行日志同名，便于按目录区分职责） */
export const SCOPE_LOG_FILENAME = "review-pi.log";

export interface RunLogScope {
  /** 展示标签：`s1/2` / `group 3`（写日志头与行内 `[task]` 回退标签用） */
  readonly label: string;
  /** 本作用域独立日志的绝对路径 */
  readonly file: string;
}

const storage = new AsyncLocalStorage<RunLogScope>();

/**
 * 进入作用域时预打开作用域日志的钩子（由运行日志实现注册）。
 *
 * 作用域文件按「进入即建」而不是「首行即建」：一个分片即使没有 stderr 输出，
 * 也应该留下带有作用域标签与开始时间的日志文件，便于确认「这片跑过」。
 * 钩子是可选的：库内调用（没有 CLI 运行日志）不注册，零 IO。
 */
let scopeOpener: ((scope: RunLogScope) => void) | undefined;

/** 注册预打开钩子；返回恢复函数（关闭运行日志时调用） */
export function setScopeLogOpener(opener: ((scope: RunLogScope) => void) | undefined): () => void {
  const previous = scopeOpener;
  scopeOpener = opener;
  return () => {
    scopeOpener = previous;
  };
}

/** 在独立日志作用域中执行 `fn`；异步链路上的所有 stderr 写入都会带上该作用域 */
export function runWithLogScope<T>(scope: RunLogScope, fn: () => T): T {
  scopeOpener?.(scope);
  return storage.run(scope, fn);
}

/** 当前异步上下文的作用域；作用域外（调度、汇总、收尾）返回 `undefined` */
export function currentLogScope(): RunLogScope | undefined {
  return storage.getStore();
}
