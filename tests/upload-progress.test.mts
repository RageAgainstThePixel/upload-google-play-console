import assert from 'node:assert/strict';
import type { ReadStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import { uploadWithProgress } from '../src/upload-progress.ts';

async function captureProgress(t: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), 'play-upload-progress-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    t.mock.timers.enable({ apis: ['setInterval'] });

    const messages: string[] = [];
    const { write } = process.stdout;
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array, ...args: unknown[]) => {
        if (typeof chunk === 'string' && chunk.startsWith('Upload progress for ')) {
            messages.push(chunk.trimEnd());
            return true;
        }
        return Reflect.apply(write, process.stdout, [chunk, ...args]);
    });

    return { directory, messages };
}

describe('release upload progress', () => {
    it('reports throttled byte counts and throughput while forwarding the original body', async t => {
        const { directory, messages } = await captureProgress(t);
        let now = 0;
        t.mock.method(performance, 'now', () => now);
        const tick = (duration: number) => {
            now += duration;
            t.mock.timers.tick(duration);
        };
        const payload = Buffer.alloc(1024 * 1024, 0x3a);
        const filePath = join(directory, 'release.aab');
        await writeFile(filePath, payload);

        const response = await uploadWithProgress(filePath, async body => {
            tick(5_000);
            assert.equal(body.bytesRead, 0);
            assert.equal(messages.length, 0);

            const chunks: Buffer[] = [];
            for await (const chunk of body) {
                chunks.push(chunk);
                if (chunks.length === 1) {
                    tick(4_999);
                    assert.equal(messages.length, 0);
                    const bytesSent = body.bytesRead;
                    assert(bytesSent > 0 && bytesSent < payload.length);
                    const percent = (bytesSent / payload.length * 100).toFixed(1);
                    const rate = (bytesSent / payload.length / 5).toFixed(2);
                    tick(1);
                    assert.deepEqual(messages, [`Upload progress for release.aab: ${bytesSent}/1048576 bytes streamed (${percent}%) at ${rate} MiB/s`]);
                } else {
                    assert.equal(messages.length, 1);
                }
            }

            assert(Buffer.concat(chunks).equals(payload));
            assert.equal(messages.length, 2);
            assert.match(messages[1], /1048576\/1048576 bytes streamed \(100\.0%\) at \d+\.\d{2} MiB\/s, awaiting Google Play response$/);
            tick(10_000);
            assert.equal(messages.length, 2);
            return { versionCode: 42 };
        });

        assert.deepEqual(response, { versionCode: 42 });
    });

    it('cleans up on request failure before transfer starts and preserves the error', async t => {
        const { directory, messages } = await captureProgress(t);
        const filePath = join(directory, 'release.apk');
        await writeFile(filePath, 'APK bytes');
        const failure = new Error('Upload rejected');
        let requestBody: ReadStream | undefined;

        await assert.rejects(uploadWithProgress(filePath, async body => {
            requestBody = body;
            throw failure;
        }), error => error === failure);

        assert.equal(requestBody?.destroyed, true);
        t.mock.timers.tick(10_000);
        assert.equal(messages.length, 0);
    });
});
