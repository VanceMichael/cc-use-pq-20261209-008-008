import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { MapFault, strictUtf8 } from '../format/binary.js';

export async function bounded(path:string,max:number):Promise<Buffer> {
  const handle=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const before=await handle.stat();
    if (!before.isFile()) {
      throw new MapFault('contract','input must be a regular file');
    }
    if (before.size>max) {
      throw new MapFault('capacity','input file exceeds allowed size');
    }
    const content=Buffer.alloc(before.size);
    let cursor=0;
    while (cursor<content.length) {
      const next=await handle.read(content,cursor,content.length-cursor,cursor);
      if (!next.bytesRead) {
        throw new MapFault('conflict','input changed while reading');
      }
      cursor+=next.bytesRead;
    }
    const extra=await handle.read(Buffer.alloc(1),0,1,cursor);
    const after=await handle.stat();
    if (extra.bytesRead || before.mtimeMs!==after.mtimeMs || before.ctimeMs!==after.ctimeMs) {
      throw new MapFault('conflict','input changed while reading');
    }
    return content;
  } finally {
    await handle.close();
  }
}

export async function fromJson(path:string,max:number) {
  const words=strictUtf8(await bounded(path,max),'JSON file');
  try {
    return JSON.parse(words) as unknown;
  } catch {
    throw new MapFault('format','invalid JSON file');
  }
}

export async function replace(path:string,data:Buffer|string) {
  const folder=dirname(path);
  const scratch=join(folder,`.${basename(path)}.${randomBytes(8).toString('hex')}.tmp`);
  const handle=await open(scratch,'wx',0o600);
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(scratch,path);
    const directory=await open(folder,'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await unlink(scratch).catch((cause:NodeJS.ErrnoException)=>{
      if (cause.code!=='ENOENT') {
        throw new AggregateError([error,cause],'output and cleanup failed');
      }
    });
    throw error;
  }
}
