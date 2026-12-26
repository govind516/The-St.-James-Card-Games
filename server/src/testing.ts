/**
 * Test-facing barrel: re-exports the server modules used by the Jest suites
 * with no side effects (no server listen, no file logging, no timers).
 */
export { AuditLogger, readAuditFile } from "./audit";
export type { AuditEvent, AuditInput, AuditSink } from "./audit";
export { MemoryRepository } from "./db/memoryRepository";
export { MemoryStateStore } from "./infra/memoryStateStore";
export { RoomError, RoomService } from "./room/RoomService";
export type { RoomServiceHooks, RoomServiceOptions } from "./room/RoomService";
export { createGameAdapter, createAllGameAdapters, PokerGameAdapter, UnoGameAdapter, RummyGameAdapter, TeenPattiGameAdapter, CallbreakGameAdapter, SUPPORTED_GAME_TYPES } from "./game";
export type { GameAdapter, GameEvent, RoundResult } from "./game";
export { createApp } from "./bootstrap";
export type { AppInstance, AppOptions } from "./bootstrap";
export { attachRealtime } from "./realtime";
export { rummyTestDealEnabled } from "./testHooks";
export { createHttpApp } from "./http";
export { replayHand, handFromAudit, compareHandStates, stepsFromHand, stepsFromActions } from "./replay";
export { runSimulation } from "./sim/run";
export { runUnoSimulation } from "./sim/unoRun";
export { verifyHandOutcome, computeExpectedPots } from "./sim/verify";
export { runTeenPattiSimulation } from "./sim/teenPattiRun";
export type { TeenPattiSimulationOptions, TeenPattiSimulationReport } from "./sim/teenPattiRun";
export { runCallbreakSimulation, callbreakOracleFacts } from "./sim/callbreakRun";
export type { CallbreakSimulationOptions, CallbreakSimulationReport } from "./sim/callbreakRun";
