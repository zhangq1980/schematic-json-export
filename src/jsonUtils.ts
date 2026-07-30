/** Pure JSON / string helpers extracted from index.ts monolith. */
import type { JsonValue } from './types';

export function compactJsonObject(input: Record<string, JsonValue | undefined>): Record<string, JsonValue> {
	const output: Record<string, JsonValue> = {};
	for (const [key, value] of Object.entries(input)) {
		if (value !== undefined && value !== '') output[key] = value;
	}
	return output;
}


export function toJsonObject(value: unknown): Record<string, JsonValue> {
	const json = toJsonValue(value);
	if (json && typeof json === 'object' && !Array.isArray(json)) return json;
	return {};
}


export function toJsonValue(value: unknown, depth = 0, seen = new WeakSet<object>()): JsonValue {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
	if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
	if (typeof value === 'undefined') return null;
	if (typeof value === 'function') return `[Function ${(value as { name?: string }).name || 'anonymous'}]`;
	if (typeof value !== 'object') return String(value);
	if (seen.has(value)) return '[Circular]';
	if (depth > 5) return '[MaxDepth]';
	seen.add(value);
	if (Array.isArray(value)) {
		return value.slice(0, 200).map(item => toJsonValue(item, depth + 1, seen));
	}
	const record = value as Record<string, unknown>;
	const output: Record<string, JsonValue> = {};
	for (const key of Object.keys(record).slice(0, 120)) {
		output[key] = toJsonValue(record[key], depth + 1, seen);
	}
	seen.delete(value);
	return output;
}


export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return Boolean(value && typeof value === 'object' && typeof (value as { then?: unknown }).then === 'function');
}


export function uniqueStrings(values: string[]): string[] {
	const seen = new Set<string>();
	const output: string[] = [];
	for (const value of values.filter(Boolean)) {
		if (seen.has(value)) continue;
		seen.add(value);
		output.push(value);
	}
	return output;
}


export function stringValue(value: JsonValue | undefined): string {
	return typeof value === 'string' ? value : '';
}


export function numberValue(value: JsonValue | undefined): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}


export function stringArrayValue(value: JsonValue | string[] | undefined): string[] {
	if (typeof value === 'string') return [value].filter(Boolean);
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === 'string' && Boolean(item));
}


export function sanitizeFilenamePart(value: string): string {
	const sanitized = value.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40);
	return sanitized || 'query';
}


export function formatTimestampForFilename(date: Date): string {
	return date.toISOString().replace(/[:.]/g, '-');
}


export function assertNumber(errors: string[], value: unknown, path: string): void {
	if (typeof value !== 'number' || Number.isNaN(value)) {
		errors.push(`${path} must be a number.`);
	}
}


export function getErrorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (error && typeof error === 'object') {
		try {
			return JSON.stringify(error);
		}
		catch {
			return String(error);
		}
	}
	return String(error);
}


export function getNetworkAwareErrorMessage(error: unknown, action: string): string {
	const message = getErrorMessage(error);
	const lower = message.toLowerCase();
	if (/timeout|超时|network|offline|failed to fetch|load failed|err_|econn|etimedout|dns|socket|502|503|504|gateway/.test(lower)) {
		return `${action}失败：可能是网络或嘉立创官方库连接异常，请检查网络/代理后重试。原始错误：${message}`;
	}
	return message;
}

export function normalizeId(value: string): string {
	return value.trim().toUpperCase();
}

export function isJsonObjectValue(value: JsonValue): value is Record<string, JsonValue> {
	return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
