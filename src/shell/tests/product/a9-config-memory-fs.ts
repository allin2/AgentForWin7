/** Test-only file operations for runtimes instantiated in a VM with a fake workspace path. */
export function createConfigMemoryFs() {
  const files = new Map<string, Buffer>();
  const descriptors = new Map<number, string>();
  let nextDescriptor = 1;

  function fileFor(fd: number): string {
    const target = descriptors.get(fd);
    if (!target) throw new Error('Invalid fixture descriptor');
    return target;
  }

  return {
    mkdirSync() {},
    existsSync: (target: string) => files.has(target),
    openSync(target: string, flag: string) {
      if (flag !== 'wx') throw new Error('Expected exclusive fixture open');
      if (files.has(target)) throw Object.assign(new Error('Fixture file exists'), { code: 'EEXIST' });
      const fd = nextDescriptor++;
      descriptors.set(fd, target);
      files.set(target, Buffer.alloc(0));
      return fd;
    },
    writeSync(fd: number, buffer: Buffer, offset: number, length: number) {
      const target = fileFor(fd);
      files.set(target, Buffer.concat([files.get(target)!, buffer.subarray(offset, offset + length)]));
      return length;
    },
    fsyncSync(fd: number) { fileFor(fd); },
    closeSync(fd: number) {
      fileFor(fd);
      descriptors.delete(fd);
    },
    readFileSync: (target: string, encoding: BufferEncoding) => files.get(target)?.toString(encoding),
    renameSync(from: string, to: string) {
      const content = files.get(from);
      if (!content) throw Object.assign(new Error('Fixture file missing'), { code: 'ENOENT' });
      files.set(to, content);
      files.delete(from);
    },
    unlinkSync: (target: string) => files.delete(target),
  };
}
