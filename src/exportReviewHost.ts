/** Schematic review export iframe host, live state, bus poller (public export plugin). */
import { PLUGIN_VERSION } from './version';
import {
	AI_MAIN_TO_IFRAME_SOURCE,
	EXPORT_IFRAME_ID,
	EXPORT_REVIEW_BUS_PROGRESS_KEY,
	EXPORT_REVIEW_BUS_REQUEST_KEY,
	EXPORT_REVIEW_BUS_RESULT_KEY,
	EXPORT_REVIEW_BUS_STATUS_KEY,
	EXPORT_REVIEW_MODE_STORAGE_KEY,
	REVIEW_EXPORT_UI_TIMEOUT_MS,
} from './constants';
import {
	formatTimestampForFilename,
	getErrorMessage,
	isJsonObjectValue,
	stringValue,
} from './jsonUtils';
import { logError, logInfo, serializeError } from './pluginLog';
import { withTimeout } from './asyncUtil';
import { showError, showProgress } from './uiNotify';
import {
	buildReviewExportHighlights,
	buildSchematicReviewJson,
	type ReviewExportMode,
} from './schematicReview';
import type { AiIframeMessage, JsonValue, ReviewExportKind } from './types';

let exportReviewGenerationBusy = false;
let exportReviewBusPollTimer: ReturnType<typeof setInterval> | null = null;
let exportReviewBusLastRequestId = '';
/** In-memory export state; iframe polls via RPC (postMessage/localStorage unreliable). */
export type ExportReviewLiveState = {
	busy: boolean;
	progress: number;
	stage: string;
	indeterminate: boolean;
	runtime: string;
	mode: ReviewExportMode;
	exportKind: ReviewExportKind;
	error: string;
	content: string;
	filename: string;
	summary: Record<string, JsonValue>;
	highlights: string[];
	saved: boolean;
	updatedAt: number;
	resultId: string;
	sessionId: string;
	generationId: string;
};

let exportReviewLiveState: ExportReviewLiveState = {
	busy: false,
	progress: 0,
	stage: '空闲',
	indeterminate: false,
	runtime: PLUGIN_VERSION,
	mode: 'lite',
	exportKind: 'schematic',
	error: '',
	content: '',
	filename: '',
	summary: {},
	highlights: [],
	saved: false,
	updatedAt: Date.now(),
	resultId: '',
	sessionId: '',
	generationId: '',
};
let pendingExportAutoGenerate = false;
let exportOpenKickTimer: ReturnType<typeof setTimeout> | null = null;
let exportReviewGenerationSeq = 0;
let ensureExportIframeListener: (() => void) | null = null;

export function setExportReviewIframeListenerHook(fn: () => void): void {
	ensureExportIframeListener = fn;
}

export function setExportReviewGenerationBusy(value: boolean): void {
	exportReviewGenerationBusy = value;
}

export function getExportReviewLiveState(): ExportReviewLiveState {
	return exportReviewLiveState;
}

export function updateExportReviewLiveState(partial: Partial<ExportReviewLiveState>): void {
	exportReviewLiveState = {
		...exportReviewLiveState,
		...partial,
		runtime: PLUGIN_VERSION,
		updatedAt: Date.now(),
	};
}

export function snapshotExportReviewLiveState(extra: Record<string, JsonValue> = {}): Record<string, JsonValue> {
	const st = exportReviewLiveState;
	return {
		success: true,
		action: 'poll',
		busy: st.busy,
		progress: st.progress,
		stage: st.stage,
		indeterminate: st.indeterminate,
		runtime: st.runtime || PLUGIN_VERSION,
		mode: st.mode,
		exportKind: st.exportKind || 'schematic',
		error: st.error || '',
		content: st.content || '',
		filename: st.filename || '',
		summary: st.summary || {},
		highlights: st.highlights || [],
		saved: st.saved,
		updatedAt: st.updatedAt,
		resultId: st.resultId || '',
		hasResult: Boolean(st.content),
		sessionId: st.sessionId || '',
		generationId: st.generationId || '',
		...extra,
	};
}

export function resetExportReviewLiveState(partial: Partial<ExportReviewLiveState> = {}): void {
	const sessionId = String(partial.sessionId || Date.now());
	const mode: ReviewExportMode = partial.mode === 'full' ? 'full' : partial.mode === 'lite' ? 'lite' : loadExportReviewMode();
	const exportKind: ReviewExportKind = 'schematic';
	exportReviewLiveState = {
		busy: false,
		progress: 0,
		stage: '空闲',
		indeterminate: false,
		runtime: PLUGIN_VERSION,
		mode,
		exportKind,
		error: '',
		content: '',
		filename: '',
		summary: {},
		highlights: [],
		saved: false,
		updatedAt: Date.now(),
		resultId: '',
		sessionId,
		generationId: '',
		...partial,
	};
	// Force critical identity fields after partial spread.
	exportReviewLiveState.runtime = PLUGIN_VERSION;
	exportReviewLiveState.sessionId = String(partial.sessionId || sessionId);
	exportReviewLiveState.updatedAt = Date.now();
	exportReviewLiveState.mode = partial.mode === 'full' || partial.mode === 'lite' ? partial.mode : mode;
	exportReviewLiveState.exportKind = 'schematic';
	try {
		localStorage.removeItem(EXPORT_REVIEW_BUS_PROGRESS_KEY);
		localStorage.removeItem(EXPORT_REVIEW_BUS_RESULT_KEY);
		localStorage.removeItem(EXPORT_REVIEW_BUS_STATUS_KEY);
		localStorage.removeItem(EXPORT_REVIEW_BUS_REQUEST_KEY);
	} catch {
		// ignore
	}
}


export function replyToExportReviewIframe(target: MessageEventSource | null, payload: Record<string, JsonValue>): void {
	try {
		const action = stringValue(payload.action);
		if (action === 'progress') {
			updateExportReviewLiveState({
				busy: true,
				progress: Number(payload.progress ?? exportReviewLiveState.progress) || 0,
				stage: String(payload.stage || exportReviewLiveState.stage || '导出中…'),
				indeterminate: payload.indeterminate !== false,
				error: '',
			});
		} else if (action === 'init') {
			// Never force busy/progress here — open path owns idle vs running.
		} else if (action === 'result') {
			const summary = isJsonObjectValue(payload.summary) ? payload.summary as Record<string, JsonValue> : {};
			const highlights = Array.isArray(payload.highlights)
				? (payload.highlights as JsonValue[]).map(v => String(v)).filter(Boolean)
				: [];
			updateExportReviewLiveState({
				busy: false,
				progress: 100,
				stage: '完成',
				indeterminate: false,
				error: '',
				content: String(payload.content || ''),
				filename: String(payload.filename || ''),
				mode: stringValue(payload.mode) === 'full' ? 'full' : 'lite',
				summary,
				highlights,
				resultId: String(payload.resultId || payload.generationId || Date.now()),
				sessionId: String(payload.sessionId || exportReviewLiveState.sessionId || ''),
				generationId: String(payload.generationId || exportReviewLiveState.generationId || ''),
			});
		} else if (action === 'status') {
			const level = stringValue(payload.level);
			const msg = String(payload.message || '');
			if (level === 'error') {
				updateExportReviewLiveState({ busy: false, progress: 0, stage: '失败', indeterminate: false, error: msg });
			} else if (msg) {
				updateExportReviewLiveState({ stage: msg });
			}
		} else if (action === 'saved') {
			updateExportReviewLiveState({ saved: true, busy: false, progress: 100, stage: '完成', indeterminate: false });
		}
	} catch (error) {
		logError('exportIframe.liveState.mirror.failed', { error: serializeError(error) });
	}
	const message = { source: AI_MAIN_TO_IFRAME_SOURCE, ...payload };
	if (target && 'postMessage' in target) {
		try {
			(target as Window).postMessage(message, '*');
		}
		catch (error) {
			logError('exportIframe.reply.target.failed', { error: serializeError(error) });
		}
	}
	try {
		eda.sys_IFrame.postMessageToIFrame(EXPORT_IFRAME_ID, message);
	}
	catch (error) {
		logError('exportIframe.reply.iframe.failed', { error: serializeError(error) });
	}
	writeExportReviewBusPayload(payload);
}

export function writeExportReviewBusPayload(payload: Record<string, JsonValue>): void {
	const action = stringValue(payload.action);
	try {
		if (action === 'progress' || action === 'init') {
			localStorage.setItem(EXPORT_REVIEW_BUS_PROGRESS_KEY, JSON.stringify({
				ts: Date.now(),
				action,
				progress: payload.progress ?? (action === 'init' ? 3 : 0),
				stage: payload.stage || (action === 'init' ? '页面已打开，准备导出…' : ''),
				indeterminate: payload.indeterminate !== false,
				runtime: payload.runtime || PLUGIN_VERSION,
				defaultMode: payload.defaultMode || loadExportReviewMode(),
			}));
		}
		if (action === 'result') {
			localStorage.setItem(EXPORT_REVIEW_BUS_RESULT_KEY, JSON.stringify({
				ts: Date.now(),
				action: 'result',
				content: payload.content || '',
				filename: payload.filename || '',
				mode: payload.mode || 'lite',
				summary: payload.summary || {},
				highlights: payload.highlights || [],
			}));
			localStorage.setItem(EXPORT_REVIEW_BUS_PROGRESS_KEY, JSON.stringify({
				ts: Date.now(),
				action: 'progress',
				progress: 100,
				stage: '完成',
				indeterminate: false,
				runtime: PLUGIN_VERSION,
			}));
		}
		if (action === 'status') {
			localStorage.setItem(EXPORT_REVIEW_BUS_STATUS_KEY, JSON.stringify({
				ts: Date.now(),
				level: payload.level || '',
				message: payload.message || '',
			}));
			if (stringValue(payload.level) === 'error') {
				localStorage.setItem(EXPORT_REVIEW_BUS_PROGRESS_KEY, JSON.stringify({
					ts: Date.now(),
					action: 'progress',
					progress: 0,
					stage: '失败',
					indeterminate: false,
					runtime: PLUGIN_VERSION,
				}));
			}
		}
		if (action === 'saved') {
			localStorage.setItem(EXPORT_REVIEW_BUS_STATUS_KEY, JSON.stringify({
				ts: Date.now(),
				level: 'ok',
				message: payload.message || ('已保存：' + String(payload.filename || '')),
				filename: payload.filename || '',
			}));
		}
	}
	catch (error) {
		logError('exportIframe.bus.write.failed', { action, error: serializeError(error) });
	}
}

export function loadExportReviewMode(): ReviewExportMode {
	try {
		const saved = localStorage.getItem(EXPORT_REVIEW_MODE_STORAGE_KEY);
		if (saved === 'full' || saved === 'lite') return saved;
	}
	catch {
		// ignore
	}
	return 'lite';
}

export function rememberExportReviewMode(mode: ReviewExportMode): void {
	try {
		localStorage.setItem(EXPORT_REVIEW_MODE_STORAGE_KEY, mode);
	}
	catch {
		// ignore
	}
}

export function clearExportReviewBusRequest(): void {
	try {
		localStorage.removeItem(EXPORT_REVIEW_BUS_REQUEST_KEY);
	}
	catch {
		// ignore
	}
}

export function startExportReviewBusPoller(): void {
	if (exportReviewBusPollTimer) return;
	exportReviewBusPollTimer = setInterval(() => {
		try {
			const raw = localStorage.getItem(EXPORT_REVIEW_BUS_REQUEST_KEY);
			if (!raw) return;
			const req = JSON.parse(raw) as Record<string, unknown>;
			const id = String(req.id || '');
			const action = String(req.action || '');
			if (!id || id === exportReviewBusLastRequestId) return;
			exportReviewBusLastRequestId = id;
			clearExportReviewBusRequest();
			if (action === 'generate') {
				const mode: ReviewExportMode = String(req.mode || '') === 'full' ? 'full' : 'lite';
				logInfo('exportIframe.bus.request.generate', { id, mode });
				void runSchematicReviewExportGeneration(mode, null, { autoSave: false });
				return;
			}
			if (action === 'save') {
				const reviewText = String(req.text || '');
				const modeHint = String(req.mode || '') === 'full' ? 'full' : 'lite';
				const filename = String(req.filename || '') || ('schematic-review-' + modeHint + '-' + formatTimestampForFilename(new Date()) + '.json');
				if (!reviewText.trim()) {
					replyToExportReviewIframe(null, { action: 'status', level: 'error', message: '导出 JSON 为空。' });
					return;
				}
				void (async () => {
					try {
						const blob = new Blob([reviewText], { type: 'application/json;charset=utf-8' });
						await eda.sys_FileSystem.saveFile(blob, filename);
						logInfo('exportIframe.bus.saved', { filename, length: reviewText.length });
						replyToExportReviewIframe(null, { action: 'saved', filename, message: '已保存：' + filename });
					} catch (error) {
						replyToExportReviewIframe(null, { action: 'status', level: 'error', message: getErrorMessage(error) });
					}
				})();
			}
		} catch (error) {
			logError('exportIframe.bus.poll.failed', { error: serializeError(error) });
		}
	}, 250);
	logInfo('exportIframe.bus.poller.started');
}

export async function runSchematicReviewExportGeneration(
	mode: ReviewExportMode,
	target: MessageEventSource | null,
	options: { autoSave?: boolean } = {},
): Promise<void> {
	if (exportReviewGenerationBusy) {
		replyToExportReviewIframe(target, {
			action: 'status',
			level: 'error',
			message: '已有导出任务在进行中，请稍候完成后再试。',
		});
		return;
	}

	exportReviewGenerationBusy = true;
	const exportMode: ReviewExportMode = mode === 'full' ? 'full' : 'lite';
	const autoSave = options.autoSave === true;
	const generationId = String(++exportReviewGenerationSeq) + '-' + Date.now();
	const sessionId = exportReviewLiveState.sessionId || String(Date.now());
	rememberExportReviewMode(exportMode);

	// Clear previous result immediately so the page does not flash old JSON.
	updateExportReviewLiveState({
		busy: true,
		progress: 5,
		stage: '开始导出…',
		indeterminate: true,
		error: '',
		content: '',
		filename: '',
		summary: {},
		highlights: [],
		saved: false,
		mode: exportMode,
		resultId: '',
		sessionId,
		generationId,
	});
	try {
		localStorage.removeItem(EXPORT_REVIEW_BUS_RESULT_KEY);
		localStorage.removeItem(EXPORT_REVIEW_BUS_STATUS_KEY);
		localStorage.removeItem(EXPORT_REVIEW_BUS_PROGRESS_KEY);
	} catch { /* ignore */ }

	const isCurrent = () => exportReviewLiveState.generationId === generationId;

	const pushProgress = (progress: number, stage: string, indeterminate = true) => {
		if (!isCurrent()) return;
		replyToExportReviewIframe(target, {
			action: 'progress',
			progress,
			stage,
			indeterminate: indeterminate && progress > 0 && progress < 100,
			sessionId,
			generationId,
		});
		try { showProgress(progress, stage); } catch { /* ignore */ }
	};

	try {
		const exportKind: ReviewExportKind = 'schematic';
		pushProgress(8, '读取元件…', true);
		const reviewJson = await withTimeout(
			buildSchematicReviewJson({
				mode: exportMode,
				onProgress: (progress, stage) => {
					pushProgress(progress, stage, progress > 0 && progress < 100);
				},
			}),
			REVIEW_EXPORT_UI_TIMEOUT_MS,
			'schematic review JSON generation',
		);
		if (!isCurrent()) {
			logInfo('exportIframe.generated.staleIgnored', { generationId, current: exportReviewLiveState.generationId });
			return;
		}
		const content = JSON.stringify(reviewJson, null, 2);
		const filename = 'schematic-review-' + exportMode + '-' + formatTimestampForFilename(new Date()) + '.json';
		const summary = isJsonObjectValue(reviewJson.summary) ? reviewJson.summary : {};
		const highlights = buildReviewExportHighlights(reviewJson);
		const resultId = generationId;
		logInfo('exportIframe.generated', { mode: exportMode, length: content.length, summary, generationId });

		replyToExportReviewIframe(target, {
			action: 'result',
			content,
			filename,
			mode: exportMode,
			summary,
			highlights,
			saved: false,
			sessionId,
			generationId,
			resultId,
		});

		if (autoSave && isCurrent()) {
			try {
				const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
				await eda.sys_FileSystem.saveFile(blob, filename);
				if (!isCurrent()) return;
				updateExportReviewLiveState({
					saved: true,
					busy: false,
					progress: 100,
					stage: '完成',
					indeterminate: false,
				});
				replyToExportReviewIframe(target, {
					action: 'saved',
					filename,
					message: '已保存：' + filename,
					progress: 100,
					stage: '完成',
					sessionId,
					generationId,
				});
			} catch (saveError) {
				if (!isCurrent()) return;
				const saveMsg = getErrorMessage(saveError);
				logError('exportIframe.autoSave.failed', { error: serializeError(saveError) });
				replyToExportReviewIframe(target, {
					action: 'status',
					level: 'error',
					message: 'JSON 已生成，但保存失败：' + saveMsg + '。请在导出页点「下载文件」或「复制 JSON」。',
				});
				updateExportReviewLiveState({
					busy: false,
					progress: 100,
					stage: '完成（保存失败）',
					indeterminate: false,
				});
			}
		}
	} catch (error) {
		if (!isCurrent()) return;
		const msg = getErrorMessage(error);
		logError('exportIframe.generate.failed', { mode: exportMode, error: serializeError(error) });
		replyToExportReviewIframe(target, { action: 'status', level: 'error', message: msg });
		try { showError('导出原理图 JSON 失败：' + msg); } catch { /* ignore */ }
	} finally {
		// Only the current generation may clear the busy flag.
		if (isCurrent()) {
			exportReviewGenerationBusy = false;
			if (exportReviewLiveState.content) {
				updateExportReviewLiveState({ busy: false, progress: 100, stage: '完成', indeterminate: false });
			} else if (exportReviewLiveState.busy && !exportReviewLiveState.error) {
				updateExportReviewLiveState({ busy: false });
			}
		}
	}
}

export async function openSchematicReviewExportIframe(options: { autoGenerate?: boolean } = {}): Promise<void> {
	return openReviewExportIframe({ kind: 'schematic', autoGenerate: options.autoGenerate });
}

export async function openReviewExportIframe(options: { kind?: ReviewExportKind; autoGenerate?: boolean } = {}): Promise<void> {
	if (ensureExportIframeListener) ensureExportIframeListener();
	startExportReviewBusPoller();
	const exportKind: ReviewExportKind = 'schematic';
	const autoGenerate = options.autoGenerate === true;
	const defaultMode = loadExportReviewMode();
	const sessionId = String(Date.now());
	const windowTitle = '导出原理图 JSON';
	const subtitle = '只读导出 · 精简可靠 · 可复制/下载';

	// New open = new session; drop any previous result so UI does not flash old 100%.
	resetExportReviewLiveState({
		sessionId,
		mode: defaultMode,
		exportKind,
		busy: autoGenerate,
		progress: autoGenerate ? 2 : 0,
		stage: autoGenerate ? '正在打开导出页…' : '就绪',
		indeterminate: autoGenerate,
	});
	pendingExportAutoGenerate = autoGenerate;

	replyToExportReviewIframe(null, {
		action: 'init',
		runtime: PLUGIN_VERSION,
		defaultMode,
		exportKind,
		title: windowTitle,
		subtitle,
		autoGenerate: false,
		stage: autoGenerate ? '正在打开导出页…' : '就绪',
		progress: autoGenerate ? 2 : 0,
		sessionId,
		content: '',
		hasResult: false,
		resultId: '',
		generationId: '',
	});

	void (async () => {
		try {
			const alreadyOpen = await eda.sys_IFrame.isIFrameAlreadyExist(EXPORT_IFRAME_ID);
			if (alreadyOpen) {
				try { await eda.sys_IFrame.showIFrame(EXPORT_IFRAME_ID); }
				catch (error) { logError('exportIframe.show.failed', { error: serializeError(error) }); }
			} else {
				await eda.sys_IFrame.openIFrame('/iframe/export-review.html', 920, 760, EXPORT_IFRAME_ID, {
					title: windowTitle,
					maximizeButton: true,
					minimizeButton: true,
					grayscaleMask: false,
				}).catch((error: unknown) => {
					logError('exportIframe.open.failed', { error: serializeError(error) });
				});
			}
		} catch (error) {
			logError('exportIframe.open.wrap.failed', { error: serializeError(error) });
		}
	})();

	if (autoGenerate) {
		pendingExportAutoGenerate = false;
		exportReviewGenerationBusy = false;
		logInfo('exportIframe.kick.mainImmediate', { mode: defaultMode, exportKind, sessionId });
		void runSchematicReviewExportGeneration(defaultMode, null, { autoSave: false });
	}
}

export async function handleExportReviewIframeMessage(message: AiIframeMessage, target: MessageEventSource | null): Promise<void> {
	const action = stringValue((message as any).action);
	try {
		if (action === 'ready') {
			const defaultMode = loadExportReviewMode();
			const exportKind: ReviewExportKind = 'schematic';
			replyToExportReviewIframe(target, {
				action: 'init',
				runtime: PLUGIN_VERSION,
				defaultMode,
				exportKind,
				title: '导出原理图 JSON',
				subtitle: '只读导出 · 精简可靠 · 可复制/下载',
				autoGenerate: false,
				sessionId: exportReviewLiveState.sessionId,
				generationId: exportReviewLiveState.generationId,
				// Do not resend old content on ready; page will poll live state.
				progress: Number(exportReviewLiveState.progress) || 0,
				stage: exportReviewLiveState.stage || '页面已就绪',
			});
			// Main open path already kicks export. Ready must not start a second job.
			pendingExportAutoGenerate = false;
			return;
		}
		if (action === 'generate') {
			const mode: ReviewExportMode = stringValue((message as any).mode) === 'full' ? 'full' : 'lite';
			pendingExportAutoGenerate = false;
			await runSchematicReviewExportGeneration(mode, target, { autoSave: false });
			return;
		}
		if (action === 'save') {
			const reviewText = String((message as any).text || '');
			if (!reviewText.trim()) throw new Error('导出 JSON 为空。');
			const modeHint = stringValue((message as any).mode) === 'full' ? 'full' : 'lite';
			const kindHint = 'schematic';
			const filename = stringValue((message as any).filename)
				|| (kindHint + '-review-' + modeHint + '-' + formatTimestampForFilename(new Date()) + '.json');
			const blob = new Blob([reviewText], { type: 'application/json;charset=utf-8' });
			await eda.sys_FileSystem.saveFile(blob, filename);
			logInfo('exportIframe.saved', { filename, length: reviewText.length });
			replyToExportReviewIframe(target, { action: 'saved', filename, message: '已保存：' + filename });
			return;
		}
		logInfo('exportIframe.unknownAction', { action });
	} catch (error) {
		const msg = getErrorMessage(error);
		logError('exportIframe.failed', { action, error: serializeError(error) });
		replyToExportReviewIframe(target, { action: 'status', level: 'error', message: msg });
	}
}
