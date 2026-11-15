export function emit(data: unknown, human: () => string, json: boolean): void {
  const text = json ? JSON.stringify(data, null, 2) : human();
  if (text) process.stdout.write(`${text}\n`);
}
