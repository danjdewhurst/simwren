import { Socket } from "node:net";
import { Duplex } from "node:stream";

/** A network delay in one direction, in milliseconds. Each chunk waits `lag`, plus or minus up to `jitter`. */
export interface Lag {
  readonly lag: number;
  readonly jitter: number;
}

export const maxLagMs = 2000;

/**
 * The most bytes on the way in one direction. A full queue holds back its sender. At the longest delay of 4 seconds,
 * this is 4 MB/s, far above the traffic of a normal game.
 */
export const maxQueuedBytes = 16 * 1024 * 1024;

/**
 * Follow the frames of a client and return true once its close frame starts. The mask covers only the payload, so
 * the opcode and the length are readable.
 */
function closeWatcher() {
  let header: number[] = [];
  let skip = 0;
  return (chunk: Buffer) => {
    for (let at = 0; at < chunk.length; ) {
      if (skip) {
        const passed = Math.min(skip, chunk.length - at);
        skip -= passed;
        at += passed;
        continue;
      }
      header.push(chunk[at++] as number);
      const [first = 0, second = 0] = header;
      if ((first & 0x0f) === 8) return true;
      const short = second & 0x7f;
      const end = short === 127 ? 10 : short === 126 ? 4 : 2;
      if (header.length < end) continue;
      const length = end === 2 ? short : header.slice(2).reduce((sum, byte) => sum * 256 + byte, 0);
      skip = length + (second & 0x80 ? 4 : 0);
      header = [];
    }
    return false;
  };
}

/**
 * Hold each item for its delay. Items leave in the order in which they came, and one timer serves the queue.
 * `deliver` returns false when the receiver is full. Then the queue waits for `resume`.
 */
export function delayLine<T>({ lag, jitter }: Lag, deliver: (item: T) => boolean) {
  let queue: { item: T; due: number }[] = [];
  let timer: NodeJS.Timeout | undefined;
  let last = 0;
  let direct = false;
  let blocked = false;
  let running = false;
  function run() {
    if (running) return;
    clearTimeout(timer);
    timer = undefined;
    running = true;
    for (let next = queue[0]; next && !blocked; next = queue[0]) {
      const wait = direct ? 0 : next.due - performance.now();
      if (wait > 0) {
        timer = setTimeout(run, Math.ceil(wait));
        break;
      }
      queue.shift();
      // The receiver can call resume before deliver returns.
      blocked = true;
      if (deliver(next.item)) blocked = false;
    }
    running = false;
  }
  return {
    push(item: T) {
      // A short delay never overtakes a longer one, as on one TCP connection.
      last = Math.max(last, performance.now() + lag + (Math.random() * 2 - 1) * jitter);
      queue.push({ item, due: last });
      if (!timer) run();
    },
    /** True while the receiver is full. */
    get blocked() {
      return blocked;
    },
    resume() {
      blocked = false;
      if (!timer) run();
    },
    /** Deliver the queue now and every later item at once. */
    flush() {
      direct = true;
      run();
    },
    /** Drop the queue and its timer. */
    stop() {
      queue = [];
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * Put a delay in front of an upgraded socket. The host uses the result in place of the socket. A client that is gone
 * ends the delay, so its seat is free at once.
 */
function delaySocket(socket: Duplex, delay: Lag, head?: Buffer) {
  // `ws` sets both on a plain socket.
  if (socket instanceof Socket) socket.setTimeout(0).setNoDelay();
  /** The write that waits until the client reads again. */
  let waiting: (() => void) | undefined;
  /** The bytes on the way in each direction. */
  let received = 0;
  let sent = 0;
  const closes = closeWatcher();
  // The room reads the bytes that came with the upgrade request itself.
  let closing = head !== undefined && closes(head);
  const readMore = () => {
    if (!incoming.blocked && received < maxQueuedBytes) socket.resume();
  };
  const writeMore = () => {
    if (outgoing.blocked || sent >= maxQueuedBytes) return;
    const done = waiting;
    waiting = undefined;
    done?.();
  };
  const incoming = delayLine<Buffer | null>(delay, chunk => {
    received -= chunk?.length ?? 0;
    const more = link.push(chunk);
    // The reader can ask for more before push returns.
    if (!more && incoming.blocked) socket.pause();
    else if (more) queueMicrotask(readMore);
    return more;
  });
  const outgoing = delayLine<Buffer | (() => void)>(delay, item => {
    if (!Buffer.isBuffer(item)) {
      item();
      return true;
    }
    sent -= item.length;
    const more = socket.write(item);
    if (more) queueMicrotask(writeMore);
    return more;
  });
  function write(chunk: Buffer, done: () => void) {
    sent += chunk.length;
    outgoing.push(chunk);
    // Bytes on the way are sent, so they do not count in `bufferedAmount`. Bytes behind a client that does not read
    // or behind a full queue stay in the buffer of the host.
    waiting = done;
    writeMore();
  }
  const link = new Duplex({
    read() {
      incoming.resume();
      readMore();
    },
    write: (chunk: Buffer, _encoding, done) => write(chunk, done),
    // The header and the payload of a frame travel together.
    writev: (chunks, done) => write(Buffer.concat(chunks.map(({ chunk }) => chunk)), done),
    final(done) {
      outgoing.push(() => socket.end(done));
    },
    destroy(error, done) {
      incoming.stop();
      outgoing.stop();
      socket.destroy();
      done(error);
    },
  });
  function flush() {
    incoming.flush();
    outgoing.flush();
  }
  socket.on("data", (chunk: Buffer) => {
    received += chunk.length;
    if (received >= maxQueuedBytes) socket.pause();
    incoming.push(chunk);
    // A page that closes and connects again keeps the old connection open until the host answers. Without a delay for
    // the close, the new connection would find its own seat taken. The earlier messages go first.
    if (!closing && closes(chunk)) {
      closing = true;
      flush();
    }
  });
  socket.on("drain", () => {
    outgoing.resume();
    writeMore();
  });
  socket.on("end", () => {
    flush();
    incoming.push(null);
  });
  socket.on("error", error => link.destroy(error));
  socket.on("close", () => link.destroy());
  if (closing) flush();
  return { link, flush };
}

/** Delay the player connections of one room. */
export function createLag(delay: Lag) {
  const flushes = new Set<() => void>();
  let ended = false;
  return {
    /** `head` holds the bytes that came with the upgrade request. */
    wrap(socket: Duplex, head?: Buffer) {
      const { link, flush } = delaySocket(socket, delay, head);
      if (ended) flush();
      flushes.add(flush);
      link.once("close", () => flushes.delete(flush));
      return link;
    },
    /** Deliver all queues and delay nothing more, so the room can close without a wait. */
    end() {
      ended = true;
      for (const flush of flushes) flush();
    },
  };
}
