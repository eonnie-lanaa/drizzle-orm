import { entityKind } from '~/entity.ts';

export class DrizzleError extends Error {
	static readonly [entityKind]: string = 'DrizzleError';

	constructor({ message, cause }: { message?: string; cause?: unknown }) {
		super(message);
		this.name = 'DrizzleError';
		this.cause = cause;
	}
}

export type DrizzleQueryErrorType =
	| 'unique_violation'
	| 'not_null_violation'
	| 'foreign_key_violation'
	| 'check_violation';

export class DrizzleQueryError extends Error {
	static readonly [entityKind]: string = 'DrizzleQueryError';

	constructor(
		public query: string,
		public params: any[],
		public override cause?: Error,
	) {
		super(`Failed query: ${query}\nparams: ${params}`);
		Error.captureStackTrace(this, DrizzleQueryError);

		// ES2022+: preserves original error on `.cause`
		if (cause) (this as any).cause = cause;
	}
}

/**
 * Base class for typed database constraint errors.
 *
 * Thrown (as one of the concrete subclasses) by the query builders when the
 * underlying driver reports a constraint violation, so user code can tell
 * apart an expected error — e.g. a duplicate key — from any other failure
 * without parsing driver-specific messages:
 *
 * ```ts
 * try {
 * 	await db.insert(users).values({ email: 'a@example.com' });
 * } catch (e) {
 * 	if (isUniqueConstraintError(e)) {
 * 		// e.table === 'users', e.column === 'email'
 * 	}
 * 	throw e;
 * }
 * ```
 *
 * Every subclass is still an `instanceof DrizzleQueryError`, so existing
 * `catch` blocks keep working unchanged.
 */
export abstract class DrizzleConstraintError extends DrizzleQueryError {
	/** Discriminator for the kind of constraint that was violated. */
	abstract readonly type: DrizzleQueryErrorType;

	constructor(
		query: string,
		params: any[],
		cause?: Error,
		/** Name of the violated constraint, when the driver reports one. */
		public constraint?: string,
		/** Name of the table the violation belongs to, when known. */
		public table?: string,
		/** Name of the column the violation belongs to, when known. */
		public column?: string,
		/** Native driver error code (e.g. PG SQLSTATE `23505`), when known. */
		public code?: string,
	) {
		super(query, params, cause);
	}
}

export class UniqueConstraintError extends DrizzleConstraintError {
	static override readonly [entityKind]: string = 'UniqueConstraintError';

	override readonly type = 'unique_violation' as const;

	constructor(
		query: string,
		params: any[],
		cause?: Error,
		constraint?: string,
		table?: string,
		column?: string,
		code?: string,
	) {
		super(query, params, cause, constraint, table, column, code);
		this.name = 'UniqueConstraintError';
	}
}

export class NotNullConstraintError extends DrizzleConstraintError {
	static override readonly [entityKind]: string = 'NotNullConstraintError';

	override readonly type = 'not_null_violation' as const;

	constructor(
		query: string,
		params: any[],
		cause?: Error,
		constraint?: string,
		table?: string,
		column?: string,
		code?: string,
	) {
		super(query, params, cause, constraint, table, column, code);
		this.name = 'NotNullConstraintError';
	}
}

export class ForeignKeyConstraintError extends DrizzleConstraintError {
	static override readonly [entityKind]: string = 'ForeignKeyConstraintError';

	override readonly type = 'foreign_key_violation' as const;

	constructor(
		query: string,
		params: any[],
		cause?: Error,
		constraint?: string,
		table?: string,
		column?: string,
		code?: string,
	) {
		super(query, params, cause, constraint, table, column, code);
		this.name = 'ForeignKeyConstraintError';
	}
}

export class CheckConstraintError extends DrizzleConstraintError {
	static override readonly [entityKind]: string = 'CheckConstraintError';

	override readonly type = 'check_violation' as const;

	constructor(
		query: string,
		params: any[],
		cause?: Error,
		constraint?: string,
		table?: string,
		column?: string,
		code?: string,
	) {
		super(query, params, cause, constraint, table, column, code);
		this.name = 'CheckConstraintError';
	}
}

export function isUniqueConstraintError(error: unknown): error is UniqueConstraintError {
	return error instanceof UniqueConstraintError;
}

export function isNotNullConstraintError(error: unknown): error is NotNullConstraintError {
	return error instanceof NotNullConstraintError;
}

export function isForeignKeyConstraintError(error: unknown): error is ForeignKeyConstraintError {
	return error instanceof ForeignKeyConstraintError;
}

export function isCheckConstraintError(error: unknown): error is CheckConstraintError {
	return error instanceof CheckConstraintError;
}

export function isConstraintError(error: unknown): error is DrizzleConstraintError {
	return error instanceof DrizzleConstraintError;
}

type ConstraintKind = 'unique' | 'not_null' | 'foreign_key' | 'check';

interface MappedConstraint {
	kind: ConstraintKind;
	constraint?: string;
	table?: string;
	column?: string;
	code?: string;
}

function pickString(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function splitTableColumn(value: string | undefined): { table?: string; column?: string } {
	if (!value) return {};
	const dot = value.indexOf('.');
	if (dot === -1) return { column: value };
	return { table: value.slice(0, dot), column: value.slice(dot + 1) };
}

/**
 * Maps a PostgreSQL driver error (node-postgres, Neon, etc.) to a constraint
 * kind. PG reports SQLSTATE codes: class `23` is "integrity constraint
 * violation" — 23505 unique, 23502 not null, 23503 foreign key, 23514 check.
 */
function mapPgError(error: Record<string, unknown>): MappedConstraint | undefined {
	const code = pickString(error['code']);
	if (!code || !/^23\d{3}$/.test(code)) return undefined;

	const kindByCode: Record<string, ConstraintKind> = {
		'23505': 'unique',
		'23502': 'not_null',
		'23503': 'foreign_key',
		'23514': 'check',
	};
	const kind = kindByCode[code];
	if (!kind) return undefined;

	const constraint = pickString(error['constraint']);
	const table = pickString(error['table']);
	let column = pickString(error['column']);
	// `Key (email)=(...) already exists.` — column is also in `detail`
	if (!column) {
		const detail = pickString(error['detail']);
		const detailMatch = detail?.match(/^Key \(([^)]+)\)=/);
		if (detailMatch) column = detailMatch[1];
	}

	return { kind, constraint, table, column, code };
}

/**
 * Maps a MySQL / SingleStore driver error (mysql2, etc.) to a constraint kind.
 * MySQL reports numeric `errno`: 1062 duplicate entry, 1048 column cannot be
 * null, 1451/1452 foreign key, 3819/4025 check constraint.
 */
function mapMySqlError(error: Record<string, unknown>): MappedConstraint | undefined {
	const errno = error['errno'];
	const code = pickString(error['code']);
	if (typeof errno !== 'number' && !(code && code.startsWith('ER_'))) return undefined;

	const kindByErrno: Record<number, ConstraintKind> = {
		1062: 'unique',
		1048: 'not_null',
		1451: 'foreign_key',
		1452: 'foreign_key',
		3819: 'check',
		4025: 'check',
	};
	const kind = kindByErrno[errno as number];
	if (!kind) return undefined;

	const message = pickString(error['sqlMessage']) ?? pickString(error['message']) ?? '';

	if (kind === 'unique') {
		const match = message.match(/for key '([^']+)'/);
		const key = match?.[1];
		if (key) {
			if (key.includes('.')) {
				const { table, column } = splitTableColumn(key);
				return { kind, table, column, code };
			}
			return { kind, constraint: key, code };
		}
		return { kind, code };
	}

	if (kind === 'not_null') {
		const match = message.match(/Column '([^']+)' cannot be null/);
		return { kind, column: match?.[1], code };
	}

	if (kind === 'foreign_key') {
		const constraintMatch = message.match(/CONSTRAINT `([^`]+)` FOREIGN KEY/);
		const tableMatch = message.match(/a foreign key constraint fails \(`[^`]+`\.`([^`]+)`/);
		return {
			kind,
			constraint: constraintMatch?.[1],
			table: tableMatch?.[1],
			code,
		};
	}

	// check
	const checkMatch = message.match(/Check constraint '([^']+)'/);
	return { kind, constraint: checkMatch?.[1], code };
}

/**
 * Maps a SQLite driver error (better-sqlite3, node:sqlite, libsql, etc.) to a
 * constraint kind. Drivers report either an extended code such as
 * `SQLITE_CONSTRAINT_UNIQUE` or `errno` 19 with the kind in the message.
 */
function mapSqliteError(error: Record<string, unknown>): MappedConstraint | undefined {
	const code = pickString(error['code']);
	const errno = error['errno'];
	const message = pickString(error['message']) ?? '';

	const kindByCode: Record<string, ConstraintKind> = {
		'SQLITE_CONSTRAINT_UNIQUE': 'unique',
		'SQLITE_CONSTRAINT_PRIMARYKEY': 'unique',
		'SQLITE_CONSTRAINT_NOTNULL': 'not_null',
		'SQLITE_CONSTRAINT_FOREIGNKEY': 'foreign_key',
		'SQLITE_CONSTRAINT_CHECK': 'check',
	};
	if (code && kindByCode[code]) {
		const kind = kindByCode[code];
		return { kind, ...parseSqliteMessage(kind, message), code };
	}

	// node:sqlite reports code `ERR_SQLITE_ERROR` with errno 19 for every
	// constraint failure, and bare `SQLITE_CONSTRAINT` carries no kind —
	// fall back to parsing the message in both cases.
	if (code !== 'SQLITE_CONSTRAINT' && errno !== 19) return undefined;

	const uniqueMatch = message.match(/UNIQUE constraint failed: ([\w.]+)/);
	if (uniqueMatch) {
		return { kind: 'unique', ...splitTableColumn(uniqueMatch[1]), code };
	}
	const notNullMatch = message.match(/NOT NULL constraint failed: ([\w.]+)/);
	if (notNullMatch) {
		return { kind: 'not_null', ...splitTableColumn(notNullMatch[1]), code };
	}
	if (/FOREIGN KEY constraint failed/.test(message)) {
		return { kind: 'foreign_key', code };
	}
	const checkMatch = message.match(/CHECK constraint failed: (\w+)/);
	if (checkMatch) {
		return { kind: 'check', constraint: checkMatch[1], code };
	}
	if (/CHECK constraint failed/.test(message)) {
		return { kind: 'check', code };
	}

	return undefined;
}

function parseSqliteMessage(
	kind: ConstraintKind,
	message: string,
): { table?: string; column?: string; constraint?: string } {
	if (kind === 'unique') {
		const match = message.match(/UNIQUE constraint failed: ([\w.]+)/);
		return match ? splitTableColumn(match[1]) : {};
	}
	if (kind === 'not_null') {
		const match = message.match(/NOT NULL constraint failed: ([\w.]+)/);
		return match ? splitTableColumn(match[1]) : {};
	}
	if (kind === 'check') {
		const match = message.match(/CHECK constraint failed: (\w+)/);
		return match ? { constraint: match[1] } : {};
	}
	return {};
}

/**
 * Converts a raw driver error thrown during query execution into a typed
 * `DrizzleQueryError`. When the driver error is a recognised constraint
 * violation (unique / not-null / foreign-key / check), the result is the
 * matching typed subclass, so callers can catch the expected failure
 * without parsing driver-specific messages. Any other error is wrapped in
 * a plain `DrizzleQueryError`, exactly as before.
 *
 * The raw driver error is always preserved on `.cause`, and every mapped
 * error is still an `instanceof DrizzleQueryError`.
 */
export function toDrizzleQueryError(query: string, params: any[], cause: unknown): DrizzleQueryError {
	if (!(cause instanceof Error)) {
		return new DrizzleQueryError(query, params, undefined);
	}

	const mapped = mapPgError(cause as unknown as Record<string, unknown>)
		?? mapMySqlError(cause as unknown as Record<string, unknown>)
		?? mapSqliteError(cause as unknown as Record<string, unknown>);

	if (!mapped) {
		return new DrizzleQueryError(query, params, cause);
	}

	const { kind, constraint, table, column, code } = mapped;
	switch (kind) {
		case 'unique':
			return new UniqueConstraintError(query, params, cause, constraint, table, column, code);
		case 'not_null':
			return new NotNullConstraintError(query, params, cause, constraint, table, column, code);
		case 'foreign_key':
			return new ForeignKeyConstraintError(query, params, cause, constraint, table, column, code);
		case 'check':
			return new CheckConstraintError(query, params, cause, constraint, table, column, code);
	}
}

export class TransactionRollbackError extends DrizzleError {
	static override readonly [entityKind]: string = 'TransactionRollbackError';

	constructor() {
		super({ message: 'Rollback' });
	}
}
