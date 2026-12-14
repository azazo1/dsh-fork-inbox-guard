/**
 * 在分叉 Agent 开始消费队列前, 取消从源会话继承的待领消息.
 * 默认分叉和显式分叉都保留所选前缀中的队列, 但不会继承未完成的领取.
 *
 * @module dsh-fork-inbox-guard
 */
import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "dsh-fork-inbox-guard";
interface PromptSectionView {
    name: string;
    order: number;
    text: string;
    replacement?: string;
    retire?: boolean;
}
interface PromptPresentationView {
    sections: PromptSectionView[];
}
declare module '@deepseek-ai/cordis' {
    interface Events {
        'system-prompt/assemble'(assembly: PromptPresentationView, context: {
            session?: {
                header?: {
                    origin?: string;
                };
            };
        }, next: () => Promise<PromptPresentationView>): Promise<PromptPresentationView>;
    }
}
export declare function apply(ctx: Context): void;
/** 仅新建的分叉需要检查消息归属. 恢复会话保留其全部队列. */
export declare function inheritedPendingInput(agent: Agent, source: SessionStartSource): boolean;
export {};
