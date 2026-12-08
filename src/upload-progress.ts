import * as core from '@actions/core';
import type { ReadStream } from 'fs';
import { open } from 'fs/promises';
import { basename } from 'path';

const progressIntervalMs = 5_000;
const bytesPerMebibyte = 1024 * 1024;

export async function uploadWithProgress<T>(filePath: string, upload: (body: ReadStream) => Promise<T>): Promise<T> {
    const file = await open(filePath, 'r');
    try {
        const { size: totalBytes } = await file.stat();
        const body = file.createReadStream();
        let lastSampleTime = performance.now();
        let lastReportedBytes = 0;

        // Poll the original request body without starting it flowing or buffering the file.
        const reportProgress = (complete: boolean) => {
            const now = performance.now();
            const elapsedSeconds = (now - lastSampleTime) / 1000;
            lastSampleTime = now;

            const bytesSent = body.bytesRead;
            if (!complete && bytesSent === lastReportedBytes) return;

            const rate = elapsedSeconds > 0 ? (bytesSent - lastReportedBytes) / bytesPerMebibyte / elapsedSeconds : 0;
            const percentage = totalBytes > 0 ? Math.min(100, bytesSent / totalBytes * 100) : 100;
            const status = complete ? ', awaiting Google Play response' : '';
            core.info(`Upload progress for ${basename(filePath)}: ${bytesSent}/${totalBytes} bytes streamed (${percentage.toFixed(1)}%) at ${rate.toFixed(2)} MiB/s${status}`);
            lastReportedBytes = bytesSent;
        };

        const interval = setInterval(() => reportProgress(false), progressIntervalMs);
        body.once('end', () => {
            clearInterval(interval);
            reportProgress(true);
        });

        try {
            return await upload(body);
        } finally {
            clearInterval(interval);
            body.destroy();
        }
    } finally {
        await file.close();
    }
}
