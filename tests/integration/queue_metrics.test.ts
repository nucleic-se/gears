import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Container } from '../../src/core/container/Container.js';
import type { IQueue } from '../../src/core/queue/interfaces.js';
import { SQLiteQueue } from '../../src/core/queue/SQLiteQueue.js';
import { Worker } from '../../src/core/queue/Worker.js';

describe('queue metrics', () => {
    let worker: Worker | undefined;
    afterEach(async () => {
        await worker?.stop();
        worker = undefined;
        vi.useRealTimers();
    });

    it('counts selected statuses while preserving detailed administrative statistics', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'gears-queue-metrics-'));
        const queue = new SQLiteQueue('jobs.sqlite', undefined, file => join(dir, file));
        try {
            await queue.add('history', {});
            const finished = (await queue.pop())!;
            await queue.complete(finished.id, finished.claimToken ?? undefined);
            await queue.add('failed-type', {});
            const failed = (await queue.pop())!;
            await queue.fail(failed.id, 'test', failed.claimToken ?? undefined);
            await queue.add('waiting', {});
            expect(await queue.statusCounts(['pending', 'processing', 'failed'])).toEqual({ pending: 1, failed: 1 });
            expect(await queue.statusCounts([])).toEqual({});
            expect((await queue.stats()).overview).toEqual({ pending: 1, processing: 0, failed: 1, completed: 1 });
            expect((await queue.stats()).breakdown.history.completed).toBe(1);
        } finally {
            await queue.close();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it.each([true, false])('uses targeted counts when supported (supported=%s)', async supported => {
        vi.useFakeTimers();
        const app = new Container();
        const gauge = vi.fn(async () => {});
        app.bind('ILogger', () => ({ info() {}, debug() {}, warn() {}, error() {} }));
        app.bind('JobHandlers', () => new Map());
        app.bind('IMetrics', () => ({ gauge, increment: async () => {}, snapshot: async () => [] }));
        const stats = vi.fn(async () => ({ overview: { pending: 2, processing: 0, failed: 3, completed: 100 }, breakdown: {} }));
        const statusCounts = vi.fn(async () => ({ pending: 2, failed: 3 }));
        const queue = { pop: async () => null, recover: async () => 0, stats,
            ...(supported ? { statusCounts } : {}) } as unknown as IQueue;
        worker = new Worker(queue, app);
        worker.start();
        await vi.advanceTimersByTimeAsync(5001);
        expect(statusCounts).toHaveBeenCalledTimes(supported ? 2 : 0);
        expect(stats).toHaveBeenCalledTimes(supported ? 0 : 2);
        if (supported) expect(statusCounts).toHaveBeenCalledWith(['pending', 'processing', 'failed']);
        expect(gauge).toHaveBeenCalledWith('queue.depth.pending', 2);
        expect(gauge).toHaveBeenCalledWith('queue.depth.processing', 0);
        expect(gauge).toHaveBeenCalledWith('queue.depth.failed', 3);
    });
});
