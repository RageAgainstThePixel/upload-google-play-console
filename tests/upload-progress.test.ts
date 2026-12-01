import { info } from '@actions/core';
import type { ReadStream } from 'fs';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { uploadWithProgress } from '../src/upload-progress';

jest.mock('@actions/core', () => ({ info: jest.fn() }));

describe('release upload progress', () => {
    let directory: string;

    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'play-upload-progress-'));
        jest.clearAllMocks();
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    });

    afterEach(async () => {
        jest.useRealTimers();
        await rm(directory, { recursive: true, force: true });
    });

    it('reports throttled byte counts and throughput while forwarding the original body', async () => {
        const payload = Buffer.alloc(1024 * 1024, 0x3a);
        const filePath = join(directory, 'release.aab');
        await writeFile(filePath, payload);

        const response = await uploadWithProgress(filePath, async body => {
            jest.advanceTimersByTime(5_000);
            expect(body.bytesRead).toBe(0);
            expect(info).not.toHaveBeenCalled();

            const chunks: Buffer[] = [];
            for await (const chunk of body) {
                chunks.push(chunk);
                if (chunks.length === 1) {
                    jest.advanceTimersByTime(4_999);
                    expect(info).not.toHaveBeenCalled();
                    const bytesSent = body.bytesRead;
                    expect(bytesSent).toBeGreaterThan(0);
                    expect(bytesSent).toBeLessThan(payload.length);
                    const percent = (bytesSent / payload.length * 100).toFixed(1);
                    const rate = (bytesSent / payload.length / 5).toFixed(2);
                    jest.advanceTimersByTime(1);
                    expect(info).toHaveBeenLastCalledWith(`Upload progress for release.aab: ${bytesSent}/1048576 bytes streamed (${percent}%) at ${rate} MiB/s`);
                } else {
                    expect(info).toHaveBeenCalledTimes(1);
                }
            }

            expect(Buffer.concat(chunks).equals(payload)).toBe(true);
            expect(info).toHaveBeenCalledTimes(2);
            expect(info).toHaveBeenLastCalledWith(expect.stringMatching(/1048576\/1048576 bytes streamed \(100\.0%\) at \d+\.\d{2} MiB\/s, awaiting Google Play response$/));
            jest.advanceTimersByTime(10_000);
            expect(info).toHaveBeenCalledTimes(2);
            return { versionCode: 42 };
        });

        expect(response).toEqual({ versionCode: 42 });
    });

    it('cleans up on request failure before transfer starts and preserves the error', async () => {
        const filePath = join(directory, 'release.apk');
        await writeFile(filePath, 'APK bytes');
        const failure = new Error('Upload rejected');
        const upload = jest.fn(async (_body: ReadStream) => { throw failure; });

        await expect(uploadWithProgress(filePath, upload)).rejects.toBe(failure);

        expect(upload.mock.calls[0][0].destroyed).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
        expect(info).not.toHaveBeenCalled();
    });
});
