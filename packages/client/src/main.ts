/**
 * Client bootstrap: nickname entry, scene + input, and keeping the HUD,
 * score bug, name labels and reset-vote UI in sync with the authoritative
 * match state. Sends throttled activity pings so the server can idle-kick.
 */
import {
  COURT,
  DASH,
  sanitizeName,
  type BotLevel,
  type ContactEvent,
  type InputMsg,
  type RequestedShot,
  type MatchMsg,
  type Role,
  type ShotEvent,
  type Slot,
  type Team,
  type Vec2,
  type VoteMsg,
} from "@padel/shared";
import { Input } from "./input.js";
import { InterpBuffer } from "./interp.js";
import { EVENT_STALE_MS, EventQueue } from "./events.js";
import { AudioEngine } from "./audio/engine.js";
import { Soundscape } from "./audio/soundscape.js";
import { screenPan, shouldPlay, type Place } from "./audio/voices.js";
import type { ConnStatus } from "./net.js";
import { Net, resolveServerUrl } from "./net.js";
import { PadelScene } from "./scene.js";
import { ByThreeCue } from "./world/bythree.js";
import type { Incoming } from "./world/landing.js";
import { Predictor, fixedSteps } from "./predict.js";
import { ScoreBug, bugModel } from "./hud/scorebug.js";
import { Banner, BannerQueue, bannerForMatch } from "./hud/banner.js";
import { botLevelLabel, servePrompt, shortName, type PointContext } from "./hud/copy.js";
import { AutoServe, devFinalMatch, devHud, readDevParams, startDevFault, type DevParams } from "./dev.js";
import { FinalCard, finalModel, type FinalModel } from "./hud/finalcard.js";
import { VotePanel, votePanelView } from "./hud/votepanel.js";
import { EmoteTray, NameTags, Reactions, type Project } from "./hud/overlays.js";
import { JoinScreen, fetchRoomCounts, roomCountsReader } from "./hud/join.js";
import { ControlsCard, ControlsLegend, escapeCloses, nextLevel } from "./hud/controls.js";
import { Coaching } from "./hud/coach.js";
import { RallyCounter, SpeedReadout } from "./hud/readout.js";
import { ServeCue, TossClock } from "./hud/servecue.js";
import { SoundButton } from "./hud/sound.js";
import { PlayerStatus } from "./hud/status.js";
import { FINAL_DELAY_MS, ReplayController, finalDue } from "./replay/controller.js";
import "./hud/hud.css";

// Asked before anything is built: the request goes out (and wakes a sleeping server) while the
// scene builds, and its 4 s timeout is not spent waiting behind that work. The first join screen
// uses this reading; a later one (after a kick) asks again.
const nextRoomCounts = roomCountsReader(() => fetchRoomCounts(resolveServerUrl()));

const app = document.getElementById("app")!;
const conn = document.getElementById("conn")!;
const connLabel = document.getElementById("conn-label")!;
const watching = document.getElementById("watching")!;
const watchingN = document.getElementById("watching-n")!;
const takeSeat = document.getElementById("takeseat") as HTMLButtonElement;
const bugEl = document.getElementById("scorebug")!;
const scoreBug = new ScoreBug(bugEl);
scoreBug.render(bugModel(null, null));
const bannerQueue = new BannerQueue();
const banner = new Banner(document.getElementById("banner")!, bannerQueue);
const serveCue = new ServeCue(document.getElementById("serveprompt")!);
const speedReadout = new SpeedReadout(document.getElementById("speed")!);
const rallyCounter = new RallyCounter(document.getElementById("rallycount")!);
const notice = document.getElementById("notice")!;
const replayTag = document.getElementById("replaytag")!;
const finalCard = new FinalCard(document.getElementById("finalcard")!, { accept: acceptVote, decline: declineVote });
const votePanel = new VotePanel(document.getElementById("votepanel")!, { accept: acceptVote, decline: declineVote });

const BASE = import.meta.env.BASE_URL;

const scene = new PadelScene(app);
const project: Project = (x, y, z) => scene.projectToScreen(x, y, z);
const nameTags = new NameTags(document.getElementById("labels")!, project, (slot) => names.get(slot));
const reactions = new Reactions(document.getElementById("reactions")!, BASE, project);
const status = new PlayerStatus(document.getElementById("status")!, project);
const tray = new EmoteTray(document.getElementById("reactbar")!, BASE, (id) => net.send({ t: "react", id }));
// The court is shared constants (the Welcome sends the same): build it now, so the join screen
// shows the floodlit arena rather than empty stands.
scene.buildCourt({ ...COURT });
if (import.meta.env.DEV) (window as unknown as { __padelScene: PadelScene }).__padelScene = scene;
const interp = new InterpBuffer();
/** Snapshot events, held until the rendered ball reaches them. */
const events = new EventQueue();
const seenSlots = new Set<string>();
const audio = new AudioEngine();
const sound = new SoundButton(document.getElementById("mutebtn")!, audio);
if (import.meta.env.DEV) (window as unknown as { __padelAudioStats: AudioEngine["stats"] }).__padelAudioStats = audio.stats;
/** The match as heard: shots, contacts, feet and the crowd. */
const soundscape = new Soundscape(audio, placeOf);
// The crowd has already roared by the time of the replay.
scene.onByThree = () => {
  if (!replay.showing) soundscape.byThree();
};
const byThree = new ByThreeCue();
const callByThree = (due: boolean): void => scene.callByThree(due);
soundscape.onGasp = (intensity) => scene.gasp(intensity);
/** Shots in the current rally, as rendered: the counter grows as it goes on. */
let rallyShots = 0;

let input: Input | null = null;
let role: Role = "spectator";
let selfSlot: Slot | null = null;
let selfTeam: Team | null = null;
/** Our rendered position (last frame), or null before the first: points at the reused `ownPoint`. */
let ownPos: { x: number; z: number } | null = null;
const ownPoint = { x: 0, z: 0 };
let inputSeq = 0;
const predictor = new Predictor();
let stepAccum = 0;
let carryShot: RequestedShot | null = null;
let carryServe = false;
/** After a replay cut short by our Space, the toss waits this long, so the eye finds the ball first. */
const TOSS_AFTER_CUT_MS = 350;
/** When that toss is due (local clock); Infinity when none is. */
let tossAt = Infinity;
let carryDash = false;
let selfYaw = 0;
/** Our Heat in the newest snapshot. */
let selfHeat = 0;
let outdated = false;
/** Dev only: what the query parameters ask for (read at bootstrap, after the nickname form opens). */
let dev: DevParams | null = null;

let match: MatchMsg | null = null;

/** z-sign of the half our team defends right now (changes on ends-swaps). */
function selfSide(): -1 | 1 {
  const sideA = match?.sideA ?? -1;
  return selfTeam === "B" ? (sideA === -1 ? 1 : -1) : sideA;
}

/** True while we are the server waiting to serve: the server pins us in place. */
function selfLocked(): boolean {
  return match !== null && match.phase === "serve" && match.serverSlot === selfSlot;
}
let lastHighlightKey: string | null = null;
const names = new Map<Slot, { name: string; team: Team; isBot: boolean }>();

/** Connection indicator, top-left: shown only while the socket is not open. */
function renderConn(status: ConnStatus): void {
  const label =
    status === "connecting" ? "Connecting…" : status === "reconnecting" ? "Reconnecting…" : status === "closed" ? "Offline" : null;
  if (label) connLabel.textContent = label;
  conn.classList.toggle("show", label !== null);
}

/** "N watching" pill, top-right: the spectator count, hidden when there are none. */
function renderWatching(spectators: number): void {
  watchingN.textContent = String(spectators);
  watching.classList.toggle("show", spectators > 0);
}

/** Spectators see "Take seat" while a seat is free; once asked it waits for the next point. */
let seatRequested = false;
let lastSeatOpen = false;
/** Set by the first Welcome: before it the nickname screen is up and nothing may be requested. */
let joined = false;
function renderTakeSeat(seatOpen: boolean): void {
  lastSeatOpen = seatOpen;
  if (!seatOpen) seatRequested = false; // someone else got it: the request is void
  const show = joined && role === "spectator" && seatOpen;
  takeSeat.classList.toggle("show", show);
  takeSeat.disabled = seatRequested;
  takeSeat.textContent = seatRequested ? "Joining next point…" : "Take seat";
}
takeSeat.addEventListener("click", () => {
  seatRequested = true;
  takeSeat.disabled = true;
  takeSeat.textContent = "Joining next point…";
  net.send({ t: "takeseat" });
});

// ── Controls: the card (first time, and on "?") and the compact legend ──────

// The card's "Reset the set" starts the vote and steps aside so the vote panel shows.
const controlsCard = new ControlsCard(
  document.getElementById("controls")!,
  closeControls,
  () => {
    closeControls();
    acceptVote();
  },
  setBotLevel,
);
const ctlLegend = document.getElementById("ctl-legend")!;
const controlsLegend = new ControlsLegend(ctlLegend, toggleControls);

function openControls(): void {
  controlsCard.show(role);
  controlsLegend.setExpanded(true);
}

function closeControls(): void {
  controlsCard.hide();
  controlsLegend.setExpanded(false);
}

function toggleControls(): void {
  if (controlsCard.showing) closeControls();
  else openControls();
}

/** On each Welcome: the legend for our role, and a card already open redrawn for it. */
function renderControls(): void {
  controlsLegend.render(role);
  ctlLegend.classList.add("show");
  ctlLegend.classList.toggle("spectator", role === "spectator");
  if (controlsCard.showing || (import.meta.env.DEV && dev?.controls)) openControls();
}

// ── Bots' level (the controls card, or L) ────────────────────────────────────

/** The Bots' level in the last roster; null before one, so the first says nothing. */
let botLevel: BotLevel | null = null;
/** We cleared the Bots (N): the room leaves the court to us until someone asks for them. */
let botsAway = false;
const NOTICE_MS = 1800;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

function setBotLevel(level: BotLevel): void {
  net.send({ t: "botlevel", level });
}

/** A new level, whoever set it: said once at the top of the frame. */
function onBotLevel(level: BotLevel | undefined): void {
  if (!level || level === botLevel) return;
  const first = botLevel === null;
  botLevel = level;
  controlsCard.setLevel(level);
  if (first) return;
  notice.textContent = `Bots · ${botLevelLabel(level)}`;
  notice.classList.add("show");
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.classList.remove("show"), NOTICE_MS);
}

/** First-match coaching; built once the dev parameters are read. */
let coaching: Coaching | null = null;

const SEATS: Slot[] = ["A1", "A2", "B1", "B2"];
const PARTNER: Record<Slot, Slot> = { A1: "A2", A2: "A1", B1: "B2", B2: "B1" };
let lastCheered: string | null = null;
/** How long a reaction stays on the LED boards. */
const BOARD_REACTION_MS = 4000;
let boardReaction: { id: string; until: number } | null = null;
let boardReactionTimer: ReturnType<typeof setTimeout> | null = null;

/** Show a reaction on the LED boards for BOARD_REACTION_MS, then clear it. */
function showBoardReaction(id: string): void {
  boardReaction = { id, until: performance.now() + BOARD_REACTION_MS };
  renderBoards();
  if (boardReactionTimer !== null) clearTimeout(boardReactionTimer);
  boardReactionTimer = setTimeout(() => {
    boardReactionTimer = null;
    boardReaction = null; // expired (cleared outright: timers may fire a hair early)
    renderBoards();
  }, BOARD_REACTION_MS);
}

/** Push the current match state and seated names to the LED boards. */
function renderBoards(): void {
  scene.setBoards({
    phase: match?.phase ?? "warmup",
    gamesA: match?.gamesA ?? 0,
    gamesB: match?.gamesB ?? 0,
    pointA: match?.pointA ?? "0",
    pointB: match?.pointB ?? "0",
    names: SEATS.map(displayName),
    reaction: boardReaction && performance.now() < boardReaction.until ? boardReaction.id : null,
  });
}

/**
 * Once per new match event: it ends the rally, and the winners celebrate. The crowd follows the
 * match by itself (`soundscape.match`).
 */
function onMatchEvent(m: MatchMsg): void {
  const key = m.eventKind ? `${m.eventKind}|${m.eventTeam ?? ""}|${m.event ?? ""}` : null;
  if (key === lastCheered) return;
  lastCheered = key;
  if (!m.eventKind) return;
  setRallyShots(0);
  if (m.eventTeam) scene.celebrate(m.eventTeam);
}

function setRallyShots(n: number): void {
  rallyShots = n;
  rallyCounter.set(n);
}

/** Our toss, timed for the meter in the serve prompt. */
const tossClock = new TossClock();

/** Lower-third serve prompt: instructions for the server, "<NAME> TO SERVE" for everyone else, or the warm-up line. */
function renderServePrompt(): void {
  const prompt = servePrompt(match, role, selfSlot, lastSeatOpen, botsAway);
  serveCue.render(prompt, prompt && "server" in prompt ? displayName(prompt.server) || prompt.server : "");
  replayTag.classList.toggle("serving", ourServe());
}

/** It is our serve and the toss is not up yet. */
function ourServe(): boolean {
  return selfSlot !== null && match?.phase === "serve" && match.awaitingServe && !match.tossing && match.serverSlot === selfSlot;
}

/** A slot's short display name, for every graphic that names a player; "" for an empty seat. */
function displayName(slot: Slot): string {
  const p = names.get(slot);
  return p ? shortName(p.name, p.isBot) : "";
}

/** What we saw of the point that just ended, for its Banner. */
function pointContext(winner: Team | null): PointContext {
  if (!winner) return { hitter: null, shots: 0 };
  const p = replay.pointSummary(winner);
  return { hitter: (p.winnerSlot && displayName(p.winnerSlot)) || null, shots: p.shots };
}

/**
 * On each match update: a new event may bring a Banner (it replaces the one on screen). The rally
 * screen stays clean, so a toss or a rally (or warm-up) clears it; the Set Banner holds until replaced.
 */
function updateBanner(m: MatchMsg, prev: MatchMsg | null): void {
  if (m.phase === "rally" || m.phase === "warmup" || m.tossing) bannerQueue.clear();
  const now = performance.now();
  const item = bannerForMatch(m, prev, pointContext(m.eventTeam));
  if (item) bannerQueue.show(item, now);
}

/** Once per frame: draw the Banner. A big one sends the other graphics aside, a small one only its neighbours. */
function tickBanner(): void {
  const now = performance.now();
  // Dev only (?banner=<kind>): hold a Banner on screen, rallies included, for screenshots. Checked
  // every frame, so it comes back after a real Banner (such as MATCH when the bots join) ends.
  if (import.meta.env.DEV && dev?.banner && !bannerQueue.current(now)) bannerQueue.show(dev.banner, now);
  banner.update(now);
  document.body.classList.toggle("banner-up", banner.showing === "big");
  document.body.classList.toggle("caption-up", banner.showing !== null && banner.showing !== "big");
}

/** The open vote (reset or rematch), from the server. */
let vote: VoteMsg | null = null;
/** We accepted the open vote (or started it): the Accept button settles. */
let acceptedVote = false;

function onVote(msg: VoteMsg): void {
  // A closed vote, or a new kind (the Rematch replaces a reset vote): our answer is spent.
  if (!msg.active || msg.kind !== vote?.kind) acceptedVote = false;
  vote = msg;
  renderVote();
}

/** Accept the open vote, or with none open, start one (a reset; after the match, a rematch). */
function acceptVote(): void {
  net.send({ t: "votereset" });
  acceptedVote = true;
  renderVote();
}

function declineVote(): void {
  net.send({ t: "votedecline" });
}

/** The vote as shown: the server's, or a dev sample (?vote=, ?finalCard=1). */
function shownVote(): VoteMsg | null {
  if (import.meta.env.DEV && (dev?.vote || dev?.finalCard) && !vote?.active) {
    const kind = dev?.vote ?? "rematch";
    const initiator = kind === "rematch" ? "MEUSS PADEL CLUB" : joinScreen.name || "Player";
    return { t: "vote", active: true, kind, initiator, accepted: 1, needed: 2 };
  }
  return vote;
}

/**
 * The vote in its two places: the Final card's footer once the match is over, else the
 * lower-third panel (Players only, between points: the rally screen stays clean).
 */
function renderVote(): void {
  const v = shownVote();
  const active = v?.active ?? false;
  finalCard.setVote({
    active,
    accepted: v?.accepted ?? 0,
    needed: v?.needed ?? 0,
    canVote: role === "player",
    acceptedByMe: acceptedVote,
  });
  const finalPhase = finalCard.showing || finalDueAt !== null || match?.phase === "over";
  const at = { player: role === "player", finalPhase, rally: match?.phase === "rally" };
  votePanel.render(votePanelView(v, at, acceptedVote));
}

// ── Final card ───────────────────────────────────────────────────────────────

/** When the Final card is due (local clock), or null when none is waiting. */
let finalDueAt: number | null = null;

/** The Final card for the current match state (a dev sample with ?finalCard=1), or null. */
function currentFinal(): FinalModel | null {
  if (import.meta.env.DEV && dev?.finalCard) return finalModel(devFinalMatch(selfTeam ?? "A"), names);
  // A dev fault (?fault=) is shot over whatever state the shared dev room is in.
  if (import.meta.env.DEV && dev?.fault) return null;
  return match ? finalModel(match, names) : null;
}

/**
 * After each match update: a finished match makes the Final card due FINAL_DELAY_MS later; a new
 * match (the Rematch, a reset) takes it off, and the MATCH Banner opens it.
 */
function updateFinal(): void {
  const model = currentFinal();
  if (model) {
    if (finalCard.showing) finalCard.show(model);
    else if (finalDueAt === null) finalDueAt = performance.now() + FINAL_DELAY_MS;
    return;
  }
  finalDueAt = null;
  if (finalCard.showing) {
    finalCard.hide();
    finalCardShowing = false;
    document.body.classList.remove("final-up");
  }
}

/** Once per frame: show the due Final card once the director is back to live; it replaces the Set Banner. */
function tickFinal(now: number): void {
  if (!finalDue(finalDueAt, now, replay.live)) return;
  finalDueAt = null;
  const model = currentFinal();
  if (!model) return;
  finalCard.show(model);
  finalCardShowing = true;
  closeControls();
  bannerQueue.clear();
  document.body.classList.add("final-up");
  renderVote();
}

// ── Join screen: the nickname form, the loading state and the reload state, over the arena ──

const joinScreen = new JoinScreen({
  onPlay: play,
  counts: nextRoomCounts,
});

function showLoading(status: ConnStatus): void {
  // Only once the player has chosen to connect; and once in, a dropped socket stays on the live
  // view: the #conn chip says "Reconnecting…".
  if (joinScreen.asking || joined) return;
  joinScreen.openLoading(status);
}

// ── Instant replay ───────────────────────────────────────────────────────────

/** True while the Final card is up: no replay starts over it. */
let finalCardShowing = false;
const replay = new ReplayController({
  setView: (on) => {
    scene.setReplay(on);
    document.body.classList.toggle("replaying", on);
  },
  finalCardShowing: () => finalCardShowing,
  forceNotable: () => import.meta.env.DEV && dev?.forceReplay === true,
});

/**
 * A recorded frame's events, as the replay reaches them: swings, hit feedback and sound, as
 * live (our own swing included), but the rally count and the crowd stay as they are.
 */
function playReplayEvents(_serverTime: number, shots: readonly ShotEvent[], contacts: readonly ContactEvent[]): void {
  scene.onEvents(shots, contacts);
  soundscape.replayEvents(shots, contacts);
}

/** Live events that come due during a replay are dropped: the screen shows recorded play. */
function dropEvents(): void {}

const net = new Net({
  onStatus: (s) => {
    renderConn(s);
    if (s !== "open") document.body.classList.remove("in-rally");
    if (s === "closed") joinScreen.closeLoading();
    else showLoading(s);
  },
  onWelcome: (msg) => {
    predictor.reset();
    interp.reset();
    byThree.reset();
    events.clear();
    // Forget the old match state too: the first update after a (re)connect never counts as a
    // point end, so a near-empty recording is never replayed.
    match = null;
    replay.reset(performance.now());
    scene.resetFeedback();
    soundscape.reset();
    tossClock.reset();
    stepAccum = 0;
    joinScreen.closeLoading();
    role = msg.role;
    // Joined to play on a full court: a Bot's Seat is ours at the next point, no click needed. (The
    // first roster, which says the Seat is open, may come after this.)
    seatRequested = msg.seatPending ?? false;
    joined = true;
    renderTakeSeat(seatRequested || lastSeatOpen);
    // The skip key is for seated Players only.
    replayTag.classList.toggle("skippable", role === "player");
    scene.buildCourt(msg.court);
    if (msg.role === "player" && msg.slot && msg.team) {
      selfSlot = msg.slot;
      selfTeam = msg.team;
      scene.setPlayerCamera(msg.team);
      scene.setSelfMarker(msg.slot);
      soundscape.setSelf(msg.slot);
      input?.dispose();
      input = new Input(scene.domElement);
    } else {
      leaveSeat();
    }
    renderVote();
    renderControls();
    if (import.meta.env.DEV && dev?.fault) {
      startDevFault(dev.fault, { side: selfSide, team: () => selfTeam, play: (h, ms) => scene.devFault(h, ms) });
    }
    if (msg.role === "player" && dev && dev.bots > 0) {
      for (let i = 0; i < dev.bots; i++) net.send({ t: "addbot" });
      dev.bots = 0;
    }
  },
  onRoster: (msg) => {
    joinScreen.setRoom(msg);
    onBotLevel(msg.botLevel);
    if (msg.players.some((p) => p.isBot)) botsAway = false;
    renderWatching(msg.spectatorCount);
    renderTakeSeat(msg.seatOpen);
    names.clear();
    for (const p of msg.players) {
      names.set(p.slot, { name: p.name, team: p.team, isBot: p.isBot });
      scene.setPlayerName(p.slot, shortName(p.name, p.isBot));
    }
    renderServePrompt();
    renderBoards();
    if (finalCard.showing) updateFinal();
  },
  onMatch: (msg) => {
    const prev = match;
    scoreBug.render(bugModel(import.meta.env.DEV && dev?.hud ? { ...msg, gamesA: 5, gamesB: 3, pointA: "40", pointB: "15" } : msg, match));
    updateBanner(msg, match);
    replay.onMatch(msg, match, performance.now());
    match = msg;
    updateFinal();
    renderVote();
    nameTags.setRally(msg.phase === "rally");
    document.body.classList.toggle("in-rally", msg.phase === "rally");
    if (!msg.tossing) tossClock.reset();
    scene.setBallHeld(msg.awaitingServe && !msg.tossing);
    renderServePrompt();
    renderBoards();
    onMatchEvent(msg);
    byThree.onMatch(msg, prev, interp.newestTime);
    const cheer = soundscape.match(msg);
    if (cheer > 0) scene.cheer(cheer, msg.eventTeam ?? undefined);
    if (import.meta.env.DEV && dev?.autoServe) autoServe?.onMatch(match);
    const hk = msg.highlight ? JSON.stringify(msg.highlight) : null;
    // Not on the first update after a (re)connect: that point ended before we were watching.
    // A dev fault (?fault=) keeps the screen to itself.
    const devFaultOn = import.meta.env.DEV && (dev?.fault ?? null) !== null;
    // A by-three left the Cage too, but nothing went wrong: no red OUT over the winner.
    if (hk && hk !== lastHighlightKey && prev && !devFaultOn && msg.pointTag !== "byThree") scene.showFault(msg.highlight!);
    lastHighlightKey = hk;
  },
  onVote,
  onKicked: (reason) => {
    showNickname(reason);
  },
  onOutdated: showOutdated,
  onReplaySkip: () => replay.skip(performance.now()),
  onReaction: (msg) => {
    reactions.show(msg.slot, msg.id);
    showBoardReaction(msg.id);
  },
  onSnapshot: (msg) => {
    interp.add(msg);
    replay.onSnapshot(msg);
    if (import.meta.env.DEV) autoServe?.onSnapshot(msg.serverTime);
    if (match?.tossing && match.serverSlot === selfSlot) tossClock.add(msg.serverTime, msg.ball.pos.y);
    events.schedule(msg.serverTime, msg.shots ?? [], msg.contacts ?? []);
    // The drawn ball gets there a little later: the hitters start their swing now.
    if (msg.shots && !replay.showing) scene.announceShots(msg.shots, (msg.serverTime - interp.renderTime) / 1000, msg.ball.vel);
    for (const p of msg.players) scene.setHeat(p.slot, p.heat ?? 0);
    if (selfSlot) {
      const me = msg.players.find((p) => p.slot === selfSlot);
      selfHeat = me?.heat ?? 0;
      if (me) predictor.reconcile(me, me.ack, selfSide(), selfLocked());
    }
  },
});

// ── Nickname / connection flow ───────────────────────────────────────────────

/** We hold no Seat: no input, no own marker, the Spectators' camera. */
function leaveSeat(): void {
  role = "spectator";
  input?.dispose();
  input = null;
  selfSlot = null;
  tossAt = Infinity;
  scene.setSpectatorCamera();
  scene.setSelfMarker(null);
  soundscape.setSelf(null);
}

function showNickname(message = ""): void {
  // Kicked: the next PLAY is a fresh join, with the loading state, and we hold no Seat: the
  // keyboard is the form's (a live Input would swallow its spaces).
  joined = false;
  leaveSeat();
  renderTakeSeat(lastSeatOpen);
  closeControls();
  ctlLegend.classList.remove("show");
  document.body.classList.remove("in-rally");
  vote = null;
  renderVote();
  joinScreen.openForm(message);
}

/** A newer client is live: the join screen offers a reload instead of the form. */
function showOutdated(): void {
  outdated = true;
  joinScreen.openOutdated();
}

function play(name: string): void {
  if (outdated) {
    location.reload();
    return;
  }
  // Straight to the loading state: the wordmark stays put while the form makes way.
  joinScreen.open("loading");
  net.connect(name, import.meta.env.DEV && dev?.watch === true);
}

showNickname();
// Touch-only devices see a note that the game needs a keyboard and mouse (CSS shows it); it can be dismissed.
document.querySelector("#desktop-note .dn-close")?.addEventListener("click", () => document.getElementById("desktop-note")?.remove());

// Dev only: the query parameters (`pnpm shoot`); ?join=<name>&bots=<n> skips the nickname card.
if (import.meta.env.DEV) {
  const d = (dev = readDevParams(location.search));
  if (d.quality) scene.forceQuality(d.quality);
  if (d.join !== null) {
    joinScreen.name = d.join;
    play(sanitizeName(d.join, "Player"));
  }
  if (d.tray) tray.set(true);
  if (d.hud) devHud({ speed: (shot) => speedReadout.shot(shot, "FRIBOURG-GO…"), rally: (n) => rallyCounter.set(n) });
  if (d.joinView === "loading") {
    joinScreen.openLoading("connecting");
  } else if (d.joinView === "outdated") showOutdated();
  const room = d.roomStatus;
  if (room) joinScreen.setRoom({ players: Array.from({ length: room.playing }, () => ({ isBot: false })), spectatorCount: room.watching });
}
// A shot of the game (?join=) is not a first match: the lessons stay out of it unless asked for.
{
  const lesson = import.meta.env.DEV ? (dev?.coach ?? null) : null;
  const quiet = import.meta.env.DEV && dev?.join != null && lesson === null;
  if (!quiet) coaching = new Coaching(document.getElementById("coach")!, lesson === "all" ? null : lesson, lesson === "all");
}

// ── Activity pings (throttled) so the server can idle-kick ───────────────────

let lastActivity = 0;
function ping(): void {
  const now = performance.now();
  if (now - lastActivity > 5000) {
    lastActivity = now;
    net.send({ t: "activity" });
  }
}
for (const ev of ["mousemove", "keydown", "mousedown"] as const) {
  window.addEventListener(ev, ping);
}

window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  const typing = e.target instanceof HTMLInputElement;
  if (e.key === "?" && !typing && ctlLegend.classList.contains("show")) {
    toggleControls();
    return;
  }
  if (e.key === "Escape") {
    const closes = escapeCloses({ controlsCard: controlsCard.showing, tray: tray.open });
    if (closes === "controls") closeControls();
    else if (closes === "tray") tray.set(false);
    if (closes) return;
  }
  if (e.code === "KeyB" && role === "player") net.send({ t: "addbot" });
  else if (e.code === "KeyN" && role === "player") {
    net.send({ t: "clearbots" });
    botsAway = true;
  } else if (e.code === "KeyL" && role === "player" && !joinScreen.showing) setBotLevel(nextLevel(botLevel ?? "club"));
  else if (e.code === "KeyT" && !typing) coaching?.skip();
  else if (e.code === "KeyM" && !(e.ctrlKey || e.metaKey || e.altKey) && !(e.target instanceof HTMLInputElement)) {
    sound.toggle();
  }
  else if (e.code === "KeyE" && role === "player" && !joinScreen.showing) {
    tray.set(!tray.open);
  }
  // Enter skips the replay for everyone (Space stays the serve toss). A focused button keeps its Enter.
  else if (
    (e.code === "Enter" || e.code === "NumpadEnter") &&
    role === "player" &&
    replay.showing &&
    !(e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement)
  ) {
    net.send({ t: "skipreplay" });
    replay.skip(performance.now());
  }
});

/** Where a world position is heard: panned by where it is on screen, fading with its distance from the camera. */
function placeOf(pos: { x: number; y: number; z: number }): Place {
  return {
    pan: screenPan(scene.projectToScreen(pos.x, pos.y, pos.z).x, scene.domElement.clientWidth),
    distance: scene.cameraDistance(pos.x, pos.y, pos.z),
  };
}

/**
 * One snapshot's shots and contacts, now that the rendered ball has reached them:
 * hit feedback, then sound. The hitter's swing started earlier, when the snapshot announced
 * the shot (`scene.announceShots`), so that the racket meets the ball now. The queue already dropped events older than
 * EVENT_STALE_MS; sound is stricter, since a late sound is heard as lag.
 */
function playEvents(
  serverTime: number,
  shots: readonly ShotEvent[],
  contacts: readonly ContactEvent[],
  lateMs: number,
): void {
  scene.onEvents(shots, contacts);
  for (const shot of shots) {
    setRallyShots(shot.kind === "serve" ? 1 : rallyShots + 1);
    speedReadout.shot(shot, displayName(shot.slot));
    coaching?.shot(shot, selfSlot);
  }
  for (const c of contacts) coaching?.contact(c.surface, c.pos.z, selfSide());
  soundscape.events(shots, contacts, shouldPlay(serverTime, serverTime + lateMs));
}

// ── Render / input loop ──────────────────────────────────────────────────────

/** Send one input (the idle defaults under `extra`) and predict it locally. */
function sendInput(move: Vec2, aim: Vec2, target: Vec2, extra: Partial<InputMsg>): InputMsg {
  const msg: InputMsg = {
    t: "input",
    seq: inputSeq++,
    ts: performance.now(),
    move,
    aim,
    target,
    shot: null,
    dash: false,
    view: interp.renderTime,
    serve: false,
    ...extra,
  };
  net.send(msg);
  predictor.applyInput({ seq: msg.seq, move: msg.move, dash: msg.dash }, selfSide(), selfLocked());
  return msg;
}

/** Dev only (?autoserve=1): serves by itself so `pnpm shoot` can show rallies. */
const autoServe = import.meta.env.DEV
  ? new AutoServe({
      locked: selfLocked,
      side: selfSide,
      renderTime: () => interp.renderTime,
      send: (extra) => {
        // We are locked at the serve spot: no movement.
        if (ownPos === null) return;
        const msg = sendInput({ x: 0, z: 0 }, autoServe!.aimAtBoxCentre(ownPos), autoServe!.boxCentre(ownPos), extra);
        if (msg.shot && selfSlot && !replay.showing) scene.triggerSwing(selfSlot);
      },
    })
  : null;

// Reused every frame, so the loop allocates no positions: each frame's avatar positions (for
// the reactions), the slots in this snapshot, and one point per slot.
const framePos = new Map<string, { x: number; z: number }>();
const present = new Set<string>();
const slotPoints = new Map<Slot, { x: number; z: number }>();

/** The reused point for `slot`, set to (x, z). */
function slotPoint(slot: Slot, x: number, z: number): { x: number; z: number } {
  let pt = slotPoints.get(slot);
  if (!pt) slotPoints.set(slot, (pt = { x: 0, z: 0 }));
  pt.x = x;
  pt.z = z;
  return pt;
}

/** Set our rendered position (the reused `ownPoint`). */
function setOwnPos(x: number, z: number): { x: number; z: number } {
  ownPoint.x = x;
  ownPoint.z = z;
  return ownPoint;
}

/** Once per frame: our meters, the toss meter and the coaching, over the live play only. */
/** Reused every frame by `tickReading`. */
const reading: Incoming = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, at: 0, now: 0, side: -1, me: ownPoint, partner: null };
const aiming = { target: { x: 0, z: 0 } as Vec2, side: -1 as -1 | 1, serving: false };

/** Once per frame, for a Player on court: the ball coming our way and our aim, for the marks on the turf. */
function tickReading(): void {
  const reached = interp.reached();
  const serving = selfLocked();
  const play = role === "player" && selfSlot !== null && ownPos !== null && reached !== null && !replay.showing && !finalCard.showing;
  if (!play || (match?.phase !== "rally" && !serving)) {
    scene.readBall(null);
    scene.setAim(null);
    return;
  }
  reading.pos = reached.ball.pos;
  reading.vel = reached.ball.vel;
  reading.at = reached.serverTime / 1000;
  reading.now = Math.max(reached.serverTime, interp.renderTime) / 1000;
  reading.side = selfSide();
  reading.partner = framePos.get(PARTNER[selfSlot!]) ?? null;
  scene.readBall(serving ? null : reading);
  aiming.target = lastTarget;
  aiming.side = reading.side;
  aiming.serving = serving;
  scene.setAim(aiming);
  scene.setDash(1 - (predictor.motion?.dashCd ?? 0) / DASH.cooldownS);
}

function tickPlayerHud(dt: number, ball: { x: number; z: number } | null, players: readonly { slot: Slot; pos: Vec2 }[]): void {
  const live = role === "player" && ball !== null && ownPos !== null && !finalCard.showing;
  if (!live || !selfSlot || !ownPos || !ball) {
    status.hide();
    serveCue.place(null);
    coaching?.update(null, dt);
    return;
  }
  if (banner.showing) status.hide();
  else status.update(ownPos.x, ownPos.z, selfSide(), import.meta.env.DEV && dev?.hud ? 3 : selfHeat, import.meta.env.DEV && dev?.hud ? 0.9 : predictor.motion?.dashCd);
  const [feet, head] = [project(ownPos.x, 0, ownPos.z), project(ownPos.x, scene.playerHeadTopY(selfSlot) ?? 1.8, ownPos.z)];
  serveCue.place(selfLocked() && match?.awaitingServe && !controlsCard.showing ? head : null);
  // The bug and the legend thin out over our own player.
  const thinned = document.body.classList;
  thinned.toggle("behind-bug", covers(bugEl, feet, head, thinned.contains("behind-bug")));
  thinned.toggle("behind-legend", covers(ctlLegend, feet, head, thinned.contains("behind-legend")));
  if (match?.tossing) serveCue.tick(interp.renderTime, tossClock.apexMs);
  const phase = match?.phase;
  coaching?.update(
    {
      open: (phase === "warmup" || phase === "rally") && !banner.showing && !controlsCard.showing,
      rally: phase === "rally",
      slot: selfSlot,
      side: selfSide(),
      own: ownPos,
      pointer: lastPointer,
      ball,
      players,
      dashing: (predictor.motion?.dash ?? 0) > 0,
      heat: selfHeat,
    },
    dt,
  );
}
// Dev only: what a scripted player needs to read (scripts drive the page with real keys and clicks).
if (import.meta.env.DEV) {
  (window as unknown as { __padel: () => unknown }).__padel = () => {
    const seen = interp.reached();
    return { match, slot: selfSlot, side: selfSide(), own: ownPos && { ...ownPos }, ball: seen?.ball, at: seen?.serverTime, now: interp.renderTime, players: seen?.players, heat: selfHeat, replaying: replay.showing };
  };
}

/** Whether a corner graphic hides a player seen between `feet` and `head` (px), the ring and racket included. */
function covers(el: HTMLElement, feet: { x: number; y: number }, head: { x: number; y: number }, already: boolean): boolean {
  // Once thinned out it stays so a little longer, or a player on its edge would make it flicker.
  const half = (feet.y - head.y) * (already ? 0.75 : 0.5);
  const [w, h] = [window.innerWidth, window.innerHeight];
  // The layout only changes with the window, and when the rows replace the warm-up: not read per frame.
  let at = corners.get(el);
  const warmup = match?.phase === "warmup";
  if (!at || at.w !== w || at.h !== h || at.warmup !== warmup) corners.set(el, (at = { w, h, warmup, box: el.getBoundingClientRect() }));
  const { box } = at;
  return feet.x + half > box.left && feet.x - half < box.right && feet.y > box.top && head.y < box.bottom;
}
const corners = new Map<HTMLElement, { w: number; h: number; warmup: boolean; box: DOMRect }>();
/** Where the pointer was at the last poll. */
let lastPointer = { x: 0, y: 0 };
/** The ground point we are aiming at (last frame). */
let lastTarget: Vec2 = { x: 0, z: 0 };

scene.start((dt) => {
  // Input and fixed-step sends run first so this frame's applyInput is already
  // reflected in the predicted position sampled below. Aim uses last frame's ownPos.
  if (input) {
    const i = input.poll();
    lastPointer = i.pointer;
    // A click between ticks must still reach the next tick.
    carryShot = i.shot ?? carryShot;
    const nowMs = performance.now();
    if (i.serve && replay.showing && ourServe()) {
      // Serving out of a replay: first the cut back to our own view, then the toss, so that it is seen whole.
      replay.skip(nowMs);
      tossAt = nowMs + TOSS_AFTER_CUT_MS;
    } else carryServe ||= i.serve;
    if (nowMs >= tossAt) {
      carryServe = true;
      tossAt = Infinity;
    }
    carryDash ||= i.dash;
    const aim =
      import.meta.env.DEV && dev?.autoServe && selfLocked() && ownPos !== null
        ? autoServe!.aimAtBoxCentre(ownPos)
        : ownPos !== null
        ? scene.aimFromPointer(i.pointer.x, i.pointer.y, ownPos.x, ownPos.z)
        : { x: 0, z: selfTeam === "A" ? 1 : -1 };
    const target =
      import.meta.env.DEV && dev?.autoServe && selfLocked() && ownPos !== null
        ? autoServe!.boxCentre(ownPos)
        : scene.groundFromPointer(i.pointer.x, i.pointer.y);
    lastTarget = target;
    if (aim.x !== 0 || aim.z !== 0) selfYaw = Math.atan2(aim.x, aim.z);
    const { steps, accumulator } = fixedSteps(stepAccum, dt);
    stepAccum = accumulator;
    for (let k = 0; k < steps; k++) {
      sendInput(i.move, aim, target, { shot: carryShot, serve: carryServe, dash: carryDash });
      carryShot = null;
      carryServe = false;
      carryDash = false;
    }
    // During a replay our avatar shows recorded play: no live swing on it.
    if (i.shot && selfSlot && !replay.showing) {
      scene.askShot(i.shot);
      scene.triggerSwing(selfSlot);
      if (ownPos) soundscape.swing(ownPos);
    }
  }

  interp.update(dt * 1000);
  const now = performance.now();
  replay.tick(now);
  events.drain(interp.renderTime, replay.showing ? dropEvents : playEvents, EVENT_STALE_MS);
  const s = interp.sample();
  framePos.clear();
  if (replay.showing) {
    // Recorded play through the Broadcast cam; our predicted position keeps tracking live input.
    const predicted = predictor.renderPosition(dt);
    if (predicted) ownPos = setOwnPos(predicted.x, predicted.z);
    const pose = replay.pose(now, playReplayEvents, (shots, inMs, vel) => scene.announceShots(shots, inMs / 1000, vel));
    scene.setPlayRate(replay.rate);
    if (pose) {
      scene.setBall(pose.ball.x, pose.ball.y, pose.ball.z);
      scene.setBallTarget(pose.ball.x, pose.ball.z);
      for (let k = 0; k < pose.count; k++) {
        const p = pose.players[k]!;
        scene.setPlayer(p.slot, p.pos.x, p.pos.y, p.pos.z, p.yaw);
        framePos.set(p.slot, p.pos);
      }
    }
  } else if (s) {
    scene.setBall(s.ball.x, s.ball.y, s.ball.z);
    scene.setBallTarget(s.ball.x, s.ball.z);
    present.clear();
    const predicted = predictor.renderPosition(dt);
    for (const p of s.players) {
      present.add(p.slot);
      seenSlots.add(p.slot);
      const mine = p.slot === selfSlot && predicted !== null;
      const x = mine ? predicted.x : p.pos.x;
      const z = mine ? predicted.z : p.pos.z;
      framePos.set(p.slot, slotPoint(p.slot, x, z));
      scene.setPlayer(p.slot, x, p.pos.y, z, mine ? selfYaw : p.yaw);
      soundscape.move(p.slot, x, z, dt);
      nameTags.update(p.slot, x, z, scene.playerHeadTopY(p.slot) ?? undefined);
      if (p.slot === selfSlot) {
        ownPos = setOwnPos(x, z);
        scene.focusCamera(x, p.pos.y, z);
      }
    }
    for (const slot of seenSlots) {
      if (!present.has(slot)) {
        scene.removePlayer(slot as Slot);
        nameTags.remove(slot as Slot);
        soundscape.forget(slot as Slot);
        seenSlots.delete(slot);
      }
    }
  }
  // After the ball is drawn: a by-three is always seen, live and in its replay.
  if (replay.showing) byThree.replay(replay.clipMs, replay.clipEndMs, callByThree);
  else byThree.live(interp.renderTime, callByThree);
  soundscape.update();
  reactions.update(framePos);
  tickFinal(now);
  tickBanner();
  tickReading();
  tickPlayerHud(dt, !replay.showing && s ? s.ball : null, s?.players ?? []);
});
