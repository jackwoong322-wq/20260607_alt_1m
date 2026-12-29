export const requestTimeoutMs = 10000;

export async function withinDeadline<T>(request: Promise<T>, milliseconds = requestTimeoutMs): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Dashboard data timed out')), milliseconds);
    });
    try {
        return await Promise.race([request, deadline]);
    } finally {
        clearTimeout(timer);
    }
}
