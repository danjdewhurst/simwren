import type { IncomingMessage } from "node:http";
import { WebSocket } from "ws";
import type { SeatChooser } from "../server.ts";
import { seatName, seatPrefix } from "./model.ts";

/** Pages reload within this time after a new room starts. Until then, their seats wait for them. */
export const reserveMs = 3000;
/** A developer has a few tabs. Forget the oldest keys, because any page can send new ones. */
const maxKeys = 64;

/**
 * Give the tab a random key and add it to the room connection, after the number of the build that the page is from.
 * This classic script runs before the game.
 * The key is in `sessionStorage` only while the page unloads, so a duplicated tab does not copy it.
 * The key of a frame of the seats page is its name, which has the slot, and the id of that page. The frame tells that page about a draw, a full room for its player and focus.
 * The first room socket of a page is its player. Each further one, such as a practice bot, gets a mark after the key.
 * When the socket of the player closes, the next one takes its place.
 * The frame stays invisible until this script runs, because without a key it can get the view of another player.
 * It is one line, so an error in a later inline script keeps its line in index.html.
 */
export const tabSeat =
  `<script>{const item="simwren-dev-tab",frame=name.startsWith("${seatPrefix}")&&frameElement;
let player,key=frame&&name+"-"+frame.dataset.page;
const take=()=>{try{key=sessionStorage.getItem(item)||key;sessionStorage.removeItem(item)}catch{}};
const tell=state=>parent.postMessage({simwrenSeat:state},location.origin);
if(frame){frame.style.opacity=1;addEventListener("pagehide",()=>{frame.style.opacity=0});
addEventListener("simwren:draw",()=>tell("drawn"));
for(const type of["focus","blur"])addEventListener(type,()=>tell("focus"))
}else{take();key||="t"+Math.random().toString(36).slice(2);
addEventListener("pageshow",event=>{if(event.persisted)take()});
addEventListener("pagehide",()=>{try{sessionStorage.setItem(item,key)}catch{}})}
WebSocket=new Proxy(WebSocket,{construct(target,args,self){let room=false,extra=false;
try{const url=new URL(args[0],document.baseURI);
if(url.host===location.host&&url.pathname==="/play"){extra=player?.readyState<2;
const build=document.querySelector("script[data-simwren-generation]")?.dataset.simwrenGeneration;
url.search+=(url.search?"&":"?")+(build?"simwren-build="+build+"&":"")+"simwren-tab="+key+(extra?".extra":"");args=[url,...args.slice(1)];room=true}}catch{}
const socket=Reflect.construct(target,args,self);
if(room&&!extra){player=socket;
if(frame)socket.addEventListener("close",event=>{if(event.code===4001)tell("full")})}
return socket}})}</script>`.replaceAll("\n", "");

/** The connections of a replaced room. */
export interface SeatedTabs {
  /** The key of each connected tab by slot. */
  readonly players: ReadonlyMap<number, string>;
  /** The slots of further connections from those tabs, such as practice bots. */
  readonly extra: ReadonlySet<number>;
}

/** Remember the seat of each browser tab, so a new room gives it back. The rules and bots never get the keys. */
export function seatMemory(now: () => number = () => performance.now()) {
  const keys = new WeakMap<IncomingMessage, { key: string; extra: boolean; build: number | undefined }>();
  /** The last slot of each key, oldest first. */
  const last = new Map<string, number>();
  /** The connections of the current room with a key, oldest first. */
  const held = new Map<WebSocket, { slot: number; key: string; extra: boolean }>();
  const reserved = new Map<number, { key: string; until: number }>();
  /** The key that a slot waits for. */
  const owner = (slot: number) => {
    const seat = reserved.get(slot);
    return seat && now() < seat.until ? seat.key : undefined;
  };

  const choose: SeatChooser = (free, socket, request) => {
    const { key, extra = false } = keys.get(request) ?? {};
    // A practice bot must not take the seat that waits for its page.
    const allowed = free.filter(slot => [undefined, extra ? undefined : key].includes(owner(slot)));
    if (key === undefined) return allowed[0];
    const before = last.get(key) ?? -1;
    // A frame of the seats page has the label of one player, so it never gets another seat.
    const slot = key.startsWith(seatPrefix)
      ? allowed.find(slot => key.startsWith(`${seatName(slot)}-`))
      : (allowed.find(slot => owner(slot) === key) ?? (allowed.includes(before) ? before : allowed[0]));
    if (slot === undefined) return undefined;
    reserved.delete(slot);
    if (!extra) {
      last.delete(key);
      last.set(key, slot);
      for (const old of last.keys()) if (last.size > maxKeys) last.delete(old);
    }
    held.set(socket, { slot, key, extra });
    socket.once("close", () => held.delete(socket));
    return slot;
  };

  return {
    choose,
    /** Take the build, the key and the mark out of the URL, so the room of a custom host gets the URL that the game asked for. */
    readKey(request: IncomingMessage) {
      const match = /[?&](?:simwren-build=(\d{1,9})&)?simwren-tab=([\w-]{1,64})(\.extra)?$/.exec(
        request.url ?? "",
      );
      if (!match) return;
      request.url = request.url?.slice(0, match.index);
      const [, build, key = "", extra] = match;
      keys.set(request, { key, extra: extra !== undefined, build: build ? Number(build) : undefined });
    },
    /** The key of a player connection, if its page sent one. A practice bot is not the player. */
    keyOf(request: IncomingMessage) {
      const tab = keys.get(request);
      return tab?.extra ? undefined : tab?.key;
    },
    /** The build of the page that opened the connection. A page that loads slowly can be from an earlier one. */
    buildOf: (request: IncomingMessage) => keys.get(request)?.build,
    /**
     * A new room replaces the current one. Keep the seats of the connected tabs. The seat of a practice
     * bot does not wait, and neither does that of an old page that still closes. A tab that still loads keeps its time.
     */
    reserve(): SeatedTabs {
      const until = now() + reserveMs;
      const extras = new Set<number>();
      /** The slot of the newest page of each key. */
      const pages = new Map<string, number>();
      for (const [socket, { slot, key, extra }] of held) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        if (extra) extras.add(slot);
        else pages.set(key, slot);
      }
      held.clear();
      const players = new Map<number, string>();
      for (const [key, slot] of pages) {
        reserved.set(slot, { key, until });
        players.set(slot, key);
      }
      return { players, extra: extras };
    },
  };
}
