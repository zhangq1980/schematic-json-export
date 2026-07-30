/** Lightweight progress/dialog helpers. */
import { PLUGIN_VERSION } from './version';
import { logInfo } from './pluginLog';

export function showInfo(message: string): void {
	destroyProgress();
	eda.sys_Dialog.showInformationMessage(message, `原理图 JSON 导出 v${PLUGIN_VERSION}`);
}

export function showError(message: string): void {
	destroyProgress();
	eda.sys_Dialog.showInformationMessage(message, `原理图 JSON 导出 v${PLUGIN_VERSION}`);
}

export function showProgress(progress: number, title: string): void {
	logInfo('progress', { progress: Math.max(0, Math.min(100, progress)), title });
}

export function showProgressForCurrent(completedSteps: number, totalSteps: number, title: string): void {
	const progress = Math.min(95, 8 + Math.round((completedSteps / Math.max(1, totalSteps)) * 87));
	showProgress(progress, title);
}

export function destroyProgress(): void {
	try {
		eda.sys_LoadingAndProgressBar.destroyProgressBar();
	}
	catch {
		// Ignore: the non-blocking progress path does not always create one.
	}
}
