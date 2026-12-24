import type { IncomingMessage } from "node:http";
import { WebSocket } from "ws";
import type { SeatChooser } from "../server.ts";

/** Pages reload within this time after a new room starts. Until then, their seats wait for them. */
export const reserveMs = 3000;
/** A developer has a few tabs. Forget the oldest keys, because any page can send new ones. */
const maxKeys = 64;

/**
 * Give the tab a random key and add it to the room connection. This classic script runs before the game.
 * The key is in `sessionStorage` only while the page unloads, so a duplicated tab does not copy it.
 */
export const tabSeat = `<script>{const item="simwren-dev-tab";let key;
const take=()=>{try{key=sessionStorage.getItem(item)||key;sessionStorage.removeItem(item)}catch{}};
take();key||="t"+Math.random().toString(36).slice(2);
addEventListener("pageshow",event=>{if(event.persisted)take()});
addEventListener("pagehide",()=>{try{sessionStorage.setItem(item,key)}catch{}});
WebSocket=new Proxy(WebSocket,{construct(target,args,self){
try{const url=new URL(args[0],document.baseURI);
if(url.host===location.host&&url.pathname==="/play"){url.search+=(url.search?"&":"?")+"simwren-tab="+key;args=[url,...args.slice(1)]}}catch{}
return Reflect.construct(target,args,self)}})}</script>`;

/** Remember the seat of each browser tab, so a new room gives it back. The rules and bots never get the keys. */
export function seatMemory(now: () => number = () => performance.now()) {
  const keys = new WeakMap<IncomingMessage, string>();
  /** The last slot of each key, oldest first. */
  const last = new Map<string, number>();
  /** The connected tabs of the current room. */
  const held = new Map<WebSocket, { slot: number; key: string }>();
  const reserved = new Map<number, { key: string; until: number }>();
  /** The key that a slot waits for. */
  const owner = (slot: number) => {
    const seat = reserved.get(slot);
    return seat && now() < seat.until ? seat.key : undefined;
  };

  const choose: SeatChooser = (free, socket, request) => {
    const key = keys.get(request);
    const open = free.filter(slot => owner(slot) === undefined);
    if (key === undefined) return open[0];
    const before = last.get(key);
    const slot = free.find(slot => owner(slot) === key) ?? (open.includes(before ?? -1) ? before : open[0]);
    if (slot === undefined) return undefined;
    reserved.delete(slot);
    last.delete(key);
    last.set(key, slot);
    for (const old of last.keys()) if (last.size > maxKeys) last.delete(old);
    held.set(socket, { slot, key });
    socket.once("close", () => held.delete(socket));
    return slot;
  };

  return {
    choose,
    /** Take the key out of the URL, so the room of a custom host gets the URL that the game asked for. */
    readKey(request: IncomingMessage) {
      const match = /[?&]simwren-tab=([\w-]{1,64})$/.exec(request.url ?? "");
      if (!match) return;
      request.url = request.url?.slice(0, match.index);
      keys.set(request, match[1] as string);
    },
    /** A new room replaces the current one. Keep the seats of the connected tabs. A tab that still loads keeps its time. */
    reserve() {
      const until = now() + reserveMs;
      for (const [socket, { slot, key }] of held)
        if (socket.readyState === WebSocket.OPEN) reserved.set(slot, { key, until });
      held.clear();
    },
  };
}
