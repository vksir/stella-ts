/**
 * 运行中会话（侧栏状态图标的数据源，`GET /api/runs`）。
 *
 * 只回答「哪些会话现在有活」：pi-durable 任务图里任一非终态、且是会话自有
 * （`owner` 缺省，不是被某个工具任务挂着的子任务）的任务，就算这个会话在跑。
 * 任务图只管活动状态，不掺会话元数据；子代理的子会话也会出现在集合里，
 * 侧栏按自己的会话列表取交集，未知 id 自然忽略。
 *
 * 实现挂一次任务图观察（`Harness.observeTaskGraph`），之后由提交增量推进内存快照；
 * 请求只读快照，不扫存储、不碰会话文档。
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskGraph } from "@earendil-works/pi-durable";

/** 从任务图提取有活动的会话 id（升序，去重）。 */
export function runningConversationIds(graph: TaskGraph): readonly number[] {
	const ids = new Set<number>();
	for (const node of Object.values(graph.tasks)) {
		// 工具任务的 owner 是产生它的 generation 任务；generation / compaction 才是会话自有。
		if (node.owner !== undefined) continue;
		ids.add(Number(node.conversationId));
	}
	return [...ids].sort((left, right) => left - right);
}

/**
 * 任务图的常驻观察者：第一次询问时挂上，之后跟随提交更新快照。
 * 观察者在 harness 存活期间一直存在（Stella 是单进程长期服务，不值得为一个
 * 只读集合做挂载/卸载抖动）。
 */
export class RunningSessions {
	#ids: readonly number[] = [];
	#observing: Promise<void> | undefined;

	constructor(private readonly harness: Harness) {}

	async list(context: Context): Promise<readonly number[]> {
		await this.#observe(context);
		return this.#ids;
	}

	#observe(context: Context): Promise<void> {
		this.#observing ??= this.#attach(context).catch((error: unknown) => {
			// 挂观察失败（harness 已关闭等）：下一轮重新尝试，不要缓存一个永远失败的 promise。
			this.#observing = undefined;
			throw error;
		});
		return this.#observing;
	}

	async #attach(context: Context): Promise<void> {
		let advanced = false;
		const observation = await this.harness.observeTaskGraph(
			{
				advance: (call) => {
					if (call.kind !== "value") return;
					advanced = true;
					this.#ids = runningConversationIds(call.value);
				},
				// Session 关闭（进程退出 / 存储失败）时保留最后一份快照即可：此时已经没人会问。
				end: () => undefined,
			},
			context,
		);
		// 观察者可能在 attach 落定前就收到过更新；这时初始值已经过时，不能再覆盖。
		if (!advanced) this.#ids = runningConversationIds(observation.value);
	}
}
