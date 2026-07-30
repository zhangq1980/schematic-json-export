/**
 * Schematic JSON Export — public plugin
 * Read-only: export current schematic as structured JSON. Simple, reliable, practical.
 */
import {
	AI_IFRAME_RPC_TOPIC,
	EXPORT_IFRAME_TO_MAIN_SOURCE,
} from './constants';
import {
	handleExportReviewIframeMessage,
	loadExportReviewMode,
	openReviewExportIframe,
	runSchematicReviewExportGeneration,
	setExportReviewGenerationBusy,
	setExportReviewIframeListenerHook,
	snapshotExportReviewLiveState,
} from './exportReviewHost';
import { getErrorMessage, stringValue } from './jsonUtils';
import { logError, logInfo, serializeError } from './pluginLog';
import type { AiIframeMessage, JsonValue } from './types';
import { showError } from './uiNotify';
import { PLUGIN_VERSION } from './version';
import type { ReviewExportMode } from './schematicReview';

let iframeListenerRegistered = false;
let iframeRpcRegistered = false;

export function activate(): void {
	logInfo('plugin.activate', { version: PLUGIN_VERSION, product: 'schematic-json-export' });
	registerIframeMessageListener();
}

export async function exportSchematicReviewJson(): Promise<void> {
	try {
		logInfo('menu.exportSchematicReviewJson');
		await openReviewExportIframe({ kind: 'schematic', autoGenerate: false });
	}
	catch (error) {
		logError('exportReview.failed', { error: serializeError(error) });
		console.error('[schematic-json-export] export failed:', error);
		showError('导出失败：' + getErrorMessage(error));
	}
}

function registerIframeMessageListener(): void {
	registerIframeRpcService();
	if (iframeListenerRegistered || typeof window === 'undefined') return;
	iframeListenerRegistered = true;
	window.addEventListener('message', (event: MessageEvent<AiIframeMessage>) => {
		const data = event.data;
		if (!data) return;
		if (data.source === EXPORT_IFRAME_TO_MAIN_SOURCE) {
			void handleExportReviewIframeMessage(data, event.source as MessageEventSource | null);
		}
	});
}

setExportReviewIframeListenerHook(registerIframeMessageListener);

function registerIframeRpcService(): void {
	if (iframeRpcRegistered) return;
	iframeRpcRegistered = true;
	try {
		eda.sys_MessageBus.rpcServicePublic(AI_IFRAME_RPC_TOPIC, async (message: AiIframeMessage) => {
			return handleIframeRpcMessage(message);
		});
		logInfo('iframe.rpc.registered', { topic: AI_IFRAME_RPC_TOPIC });
	}
	catch (error) {
		logError('iframe.rpc.register.failed', { error: serializeError(error) });
	}
}

async function handleIframeRpcMessage(message: AiIframeMessage): Promise<Record<string, JsonValue>> {
	try {
		// Accept both explicit export source and bare actions from export page.
		const exportAction = stringValue((message as any).action);
		const fromExport = message.source === EXPORT_IFRAME_TO_MAIN_SOURCE
			|| ['poll', 'exportPoll', 'getState', 'ready', 'generate', 'save'].includes(exportAction);

		if (!fromExport) {
			return { success: false, error: 'unknown-source', action: exportAction };
		}

		if (exportAction === 'poll' || exportAction === 'exportPoll' || exportAction === 'getState') {
			return snapshotExportReviewLiveState();
		}

		if (exportAction === 'ready') {
			return {
				...snapshotExportReviewLiveState(),
				success: true,
				action: 'init',
				runtime: PLUGIN_VERSION,
				defaultMode: loadExportReviewMode(),
				exportKind: 'schematic',
				title: '导出原理图 JSON',
				subtitle: '只读导出 · 精简可靠 · 可复制/下载',
				autoGenerate: false,
			};
		}

		if (exportAction === 'generate') {
			const mode: ReviewExportMode = stringValue((message as any).mode) === 'full' ? 'full' : 'lite';
			setExportReviewGenerationBusy(false);
			await runSchematicReviewExportGeneration(mode, null, { autoSave: false });
			const snap = snapshotExportReviewLiveState();
			if (!snap.content && snap.error) {
				return { ...snap, success: false };
			}
			if (!snap.content) {
				return {
					...snap,
					success: false,
					error: String(snap.error || '导出未生成内容，请重试。'),
				};
			}
			return { ...snap, success: true, action: 'result' };
		}

		if (exportAction === 'save') {
			await handleExportReviewIframeMessage(message, null);
			return snapshotExportReviewLiveState({ accepted: true, action: 'save' });
		}

		void handleExportReviewIframeMessage(message, null);
		return snapshotExportReviewLiveState({ accepted: true, action: exportAction });
	}
	catch (error) {
		logError('iframe.rpc.failed', { action: message.action, error: serializeError(error) });
		return { success: false, error: getErrorMessage(error) };
	}
}
