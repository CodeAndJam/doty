import { contextBridge, ipcRenderer } from 'electron'
import type { DotyAPI } from '../src/types'
import {
  type DecisionInput,
  EVENTS,
  type EventChannel,
  INVOKE,
  type InvokeArgs,
  type InvokeChannel,
  type PreferenceInput,
} from './ipc'

const invoke = <C extends InvokeChannel>(channel: C, ...args: InvokeArgs<C>) => ipcRenderer.invoke(channel, ...args)

const subscribe = <T>(channel: EventChannel, cb: (payload: T) => void) => {
  const handler = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

export type ProgressPayload = { modelId?: string; percent: number; downloadedMB: number; totalMB: number }

const doty = {
  // Microphone Permission
  micCheckPermission: () => invoke(INVOKE.micCheckPermission),
  micRequestPermission: () => invoke(INVOKE.micRequestPermission),
  micOpenSettings: () => invoke(INVOKE.micOpenSettings),

  // STT
  sttStart: () => invoke(INVOKE.sttStart),
  sttStop: () => invoke(INVOKE.sttStop),
  sttTranscribeChunk: (buffer: ArrayBuffer) => invoke(INVOKE.sttTranscribeChunk, buffer),
  onTranscript: (cb: (data: { text: string; elapsedMs: number; speaker?: string }) => void) =>
    subscribe(EVENTS.transcript, cb),
  onSttStatus: (cb: (status: string) => void) => subscribe(EVENTS.sttStatus, cb),
  onSttInterim: (cb: (text: string) => void) => subscribe(EVENTS.sttInterim, cb),
  onParagraphBreak: (cb: () => void) => subscribe(EVENTS.paragraphBreak, cb),
  onSttModelSwitched: (cb: (info: { id: string; label: string }) => void) => subscribe(EVENTS.sttModelSwitched, cb),

  // Music
  pickMusicFolder: () => invoke(INVOKE.pickMusicFolder),
  getMusicFolder: () => invoke(INVOKE.getMusicFolder),
  setMusicFolder: (path: string) => invoke(INVOKE.setMusicFolder, path),
  listMusic: () => invoke(INVOKE.listMusic),
  getAllMetadata: () => invoke(INVOKE.getAllMetadata),
  recommendSignals: () => invoke(INVOKE.recommendSignals),

  // Model
  modelStatus: () => invoke(INVOKE.modelStatus),
  downloadModel: (modelId?: string) => invoke(INVOKE.downloadModel, modelId),
  getSttDownloadState: () => invoke(INVOKE.getSttDownloadState),
  cancelSttDownload: () => invoke(INVOKE.cancelSttDownload),
  skipModelOnboarding: () => invoke(INVOKE.skipModelOnboarding),
  getSttModelList: () => invoke(INVOKE.getSttModelList),
  rankerStatus: () => invoke(INVOKE.rankerStatus),
  rankerDecide: (prompt: string, candidates: string[]) => invoke(INVOKE.rankerDecide, prompt, candidates),
  rankerDownload: () => invoke(INVOKE.rankerDownload) as Promise<{ ok: boolean; reason?: string }>,
  sessionEvaluate: (request: {
    state: string
    candidates: string[]
    paths: string[]
    msUntilTrackEnd: number | null
    musicEnabled: boolean
  }) => invoke(INVOKE.sessionEvaluate, request),
  sessionDecision: (row: DecisionInput) => invoke(INVOKE.sessionDecision, row),
  sessionPreference: (row: PreferenceInput) => invoke(INVOKE.sessionPreference, row),
  sessionReport: (since: number) => invoke(INVOKE.sessionReport, since),
  embeddingStatus: () => invoke(INVOKE.embeddingStatus),
  libraryLanes: () =>
    invoke(INVOKE.libraryLanes) as Promise<
      Record<string, { key: string; lane: 'music' | 'sfx'; origin: 'music' | 'sfx' }>
    >,
  librarySearch: (text: string, lane: 'music' | 'sfx', k: number) =>
    invoke(INVOKE.librarySearch, text, lane, k) as Promise<{
      mode: 'semantic' | 'text'
      items: Array<{ key: string; path: string; lane: 'music' | 'sfx'; absolute: string; origin: 'music' | 'sfx' }>
    }>,
  sfxRank: (state: string, candidates: string[]) => invoke(INVOKE.sfxRank, state, candidates) as Promise<number[]>,
  moveTrack: (path: string, target: 'music' | 'sfx') =>
    invoke(INVOKE.moveTrack, path, target) as Promise<{ ok: boolean; reason?: string; path?: string }>,
  /** Label a track without touching the disk: a lane is a label, not a folder. */
  setLane: (key: string, lane: 'music' | 'sfx') => invoke(INVOKE.setLane, key, lane) as Promise<{ ok: boolean }>,
  onEmbeddingProgress: (cb: (p: import('../src/types').IndexProgress) => void) =>
    subscribe(EVENTS.embeddingProgress, cb),
  onRankerDownloadProgress: (cb: (p: { percent: number; status: string; reason?: string }) => void) =>
    subscribe(EVENTS.rankerDownloadProgress, cb),
  onRankerStatus: (cb: (status: string) => void) => subscribe(EVENTS.rankerStatus, cb),
  getRecommendationCount: () => invoke(INVOKE.getRecommendationCount),
  setRecommendationCount: (count: number) => invoke(INVOKE.setRecommendationCount, count),
  getContext: () => invoke(INVOKE.getContext) as Promise<import('../src/lib/context').ContextConfig>,
  setContext: (config: Partial<import('../src/lib/context').ContextConfig>) =>
    invoke(INVOKE.setContext, config) as Promise<import('../src/lib/context').ContextConfig>,
  onModelProgress: (cb: (p: ProgressPayload) => void) => subscribe(EVENTS.modelProgress, cb),
  onModelStatus: (cb: (s: { ready: boolean }) => void) => subscribe(EVENTS.modelStatus, cb),
  onModelDownloadError: (cb: (e: { modelId: string; error: string }) => void) =>
    subscribe(EVENTS.modelDownloadError, cb),
  onModelDownloadCancelled: (cb: (e: { modelId: string }) => void) => subscribe(EVENTS.modelDownloadCancelled, cb),

  // STT model selection
  getSttModel: () => invoke(INVOKE.getSttModel),
  setSttModel: (model: string) => invoke(INVOKE.setSttModel, model),
  getSttLanguage: () => invoke(INVOKE.getSttLanguage),
  setSttLanguage: (language: string) => invoke(INVOKE.setSttLanguage, language),
  getSttModelStatus: () => invoke(INVOKE.getSttModelStatus),

  // Transcripts
  getTranscriptFolder: () => invoke(INVOKE.getTranscriptFolder),
  pickTranscriptFolder: () => invoke(INVOKE.pickTranscriptFolder),
  saveTranscript: (text: string) => invoke(INVOKE.saveTranscript, text),

  // Sessions
  sessionCreate: (name?: string) => invoke(INVOKE.sessionCreate, name),
  sessionList: () => invoke(INVOKE.sessionList),
  sessionLoad: (file: string) => invoke(INVOKE.sessionLoad, file),
  sessionRename: (file: string, newName: string) => invoke(INVOKE.sessionRename, file, newName),
  sessionDelete: (file: string) => invoke(INVOKE.sessionDelete, file),
  sessionGetLast: () => invoke(INVOKE.sessionGetLast),
  sessionSetActive: (file: string) => invoke(INVOKE.sessionSetActive, file),

  // Reprocess
  reprocessStart: (sessionFile: string, modelId: string) => invoke(INVOKE.reprocessStart, sessionFile, modelId),
  reprocessCancel: () => invoke(INVOKE.reprocessCancel),
  onReprocessProgress: (cb: (p: { percent: number }) => void) => subscribe(EVENTS.reprocessProgress, cb),
  onReprocessDone: (cb: (r: { file: string; cueCount: number }) => void) => subscribe(EVENTS.reprocessDone, cb),
  onReprocessError: (cb: (e: { message: string }) => void) => subscribe(EVENTS.reprocessError, cb),

  // Scanner
  triggerScan: () => invoke(INVOKE.triggerScan),
  onScanProgress: (cb: (p: { done: number; total: number; current: string }) => void) =>
    subscribe(EVENTS.scanProgress, cb),
  onScanComplete: (cb: () => void) => subscribe(EVENTS.scanComplete, cb),
  onMusicFolderChanged: (cb: (folder: string) => void) => subscribe(EVENTS.musicFolderChanged, cb),
  onSessionsChanged: (cb: () => void) => subscribe(EVENTS.sessionsChanged, cb),
  onSfxChanged: (cb: () => void) => subscribe(EVENTS.sfxChanged, cb),

  // Tags
  getTags: (filename: string) => invoke(INVOKE.getTags, filename),
  setTags: (filename: string, tags: string[]) => invoke(INVOKE.setTags, filename, tags),
  getAllTags: () => invoke(INVOKE.getAllTags),
  getTagsMap: () => invoke(INVOKE.getTagsMap),

  // Play History
  recordPlay: (itemId: string, itemType: 'music' | 'sfx') => invoke(INVOKE.recordPlay, itemId, itemType),
  getPlayFrequencies: (itemType: 'music' | 'sfx') => invoke(INVOKE.getPlayFrequencies, itemType),
  getTopPlayed: (itemType: 'music' | 'sfx', limit?: number) => invoke(INVOKE.getTopPlayed, itemType, limit),

  // SFX
  getSfxList: () => invoke(INVOKE.getSfxList),
  getSfxFolder: () => invoke(INVOKE.getSfxFolder),
  pickSfxFolder: () => invoke(INVOKE.pickSfxFolder),
  setSfxFolder: (path: string) => invoke(INVOKE.setSfxFolder, path),
  getSfxRecommendationCount: () => invoke(INVOKE.getSfxRecommendationCount),
  setSfxRecommendationCount: (count: number) => invoke(INVOKE.setSfxRecommendationCount, count),

  // Autopilot (#12)
  getAutopilotConfig: () => invoke(INVOKE.getAutopilotConfig),
  setAutopilotConfig: (config: Record<string, unknown>) => invoke(INVOKE.setAutopilotConfig, config),

  // Debug
  debugGetState: () => invoke(INVOKE.debugGetState),
  debugSetEnabled: (enabled: boolean) => invoke(INVOKE.debugSetEnabled, enabled),
  debugOpenLog: () => invoke(INVOKE.debugOpenLog),

  // Lights (Home Assistant on the LAN)
  lightsGetState: (session?: string | null) => invoke(INVOKE.lightsGetState, session),
  lightsConfigure: (input: { url: string; token?: string }) => invoke(INVOKE.lightsConfigure, input),
  lightsClear: () => invoke(INVOKE.lightsClear),
  lightsDiscover: () => invoke(INVOKE.lightsDiscover) as Promise<Array<{ name: string; url: string }>>,
  lightsSetArea: (session: string | null, areaId: string) => invoke(INVOKE.lightsSetArea, session, areaId),
  lightsSetAuto: (enabled: boolean) => invoke(INVOKE.lightsSetAuto, enabled),
  lightsSetPower: (on: boolean) => invoke(INVOKE.lightsSetPower, on),
  lightsSetBrightness: (percent: number) => invoke(INVOKE.lightsSetBrightness, percent),
  lightsSetLight: (entityId: string, patch: import('../src/types').LightPatch) =>
    invoke(INVOKE.lightsSetLight, entityId, patch),
  lightsSetPulse: (enabled: boolean) => invoke(INVOKE.lightsSetPulse, enabled),
  lightsSetMood: (mood: string) => invoke(INVOKE.lightsSetMood, mood),
  lightsSetHint: (session: string | null, hint: string) => invoke(INVOKE.lightsSetHint, session, hint),
  lightsResume: () => invoke(INVOKE.lightsResume),
  onLightsState: (cb: (state: import('../src/types').LightsState) => void) => subscribe(EVENTS.lightsState, cb),

  // Discord
  discordConnect: (token?: string) => invoke(INVOKE.discordConnect, token),
  discordDisconnect: () => invoke(INVOKE.discordDisconnect),
  discordGetState: () => invoke(INVOKE.discordGetState),
  discordGetGuilds: () => invoke(INVOKE.discordGetGuilds),
  discordGetVoiceChannels: (guildId: string) => invoke(INVOKE.discordGetVoiceChannels, guildId),
  discordJoinChannel: (guildId: string, channelId: string) => invoke(INVOKE.discordJoinChannel, guildId, channelId),
  discordLeaveChannel: () => invoke(INVOKE.discordLeaveChannel),
  discordStreamTrack: (filename: string, seekSeconds?: number) =>
    invoke(INVOKE.discordStreamTrack, filename, seekSeconds),
  discordStreamSfx: (absolutePath: string, volume?: number) => invoke(INVOKE.discordStreamSfx, absolutePath, volume),
  discordStopStream: () => invoke(INVOKE.discordStopStream),
  discordStopSfx: (absolutePath?: string) => invoke(INVOKE.discordStopSfx, absolutePath),
  discordPauseStream: () => invoke(INVOKE.discordPauseStream),
  discordResumeStream: () => invoke(INVOKE.discordResumeStream),
  discordSetVolume: (volume: number) => invoke(INVOKE.discordSetVolume, volume),
  discordGetVolume: () => invoke(INVOKE.discordGetVolume),
  discordHasToken: () => invoke(INVOKE.discordHasToken),
  discordClearToken: () => invoke(INVOKE.discordClearToken),
  discordGetAutoConnect: () => invoke(INVOKE.discordGetAutoConnect),
  discordSetAutoConnect: (enabled: boolean) => invoke(INVOKE.discordSetAutoConnect, enabled),
  discordGetCaptureState: () => invoke(INVOKE.discordGetCaptureState),
  discordSetCaptureMode: (mode: 'local' | 'all') => invoke(INVOKE.discordSetCaptureMode, mode),
  discordGetSendTranscript: () => invoke(INVOKE.discordGetSendTranscript),
  discordSetSendTranscript: (enabled: boolean) => invoke(INVOKE.discordSetSendTranscript, enabled),
  onDiscordState: (cb: (state: any) => void) => subscribe(EVENTS.discordState, cb),
  onCaptureState: (cb: (state: { mode: 'local' | 'all'; names: string[]; error: string | null }) => void) =>
    subscribe(EVENTS.captureState, cb),

  // Updates
  updateState: () => invoke(INVOKE.updateGetState),
  updateCheck: () => invoke(INVOKE.updateCheck),
  appVersion: () => invoke(INVOKE.appVersion),
  deleteModel: (kind: 'stt' | 'ranker' | 'embedder', id?: string) => invoke(INVOKE.deleteModel, kind, id),
  updateInstall: () => invoke(INVOKE.updateInstall) as Promise<{ ok: boolean; error?: string }>,
  getChangelog: () => invoke(INVOKE.getChangelog),
  dismissChangelog: (dontShowAgain: boolean) => invoke(INVOKE.dismissChangelog, dontShowAgain),
  getChangelogPref: () => invoke(INVOKE.getChangelogPref),
  setChangelogPref: (show: boolean) => invoke(INVOKE.setChangelogPref, show),
  onUpdateState: (cb: (state: import('../src/types').UpdateState) => void) => subscribe(EVENTS.updateState, cb),
} satisfies DotyAPI

contextBridge.exposeInMainWorld('doty', doty)
