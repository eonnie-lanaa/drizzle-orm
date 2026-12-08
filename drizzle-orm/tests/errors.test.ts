import { describe, expect, test } from 'vitest';
import { is } from '~/entity.ts';
import {
	CheckConstraintError,
	DrizzleConstraintError,
	DrizzleQueryError,
	ForeignKeyConstraintError,
	isCheckConstraintError,
	isConstraintError,
	isForeignKeyConstraintError,
	isNotNullConstraintError,
	isUniqueConstraintError,
	NotNullConstraintError,
	toDrizzleQueryError,
	UniqueConstraintError,
} from '~/errors.ts';

const query = 'insert into "users" ("email") values ($1)';
const params = ['a@example.com'];

function driverError(message: string, props: Record<string, unknown> = {}): Error {
	return Object.assign(new Error(message), props);
}

describe('toDrizzleQueryError', () => {
	test('PostgreSQL unique violation (23505) maps to UniqueConstraintError', () => {
		const cause = driverError('duplicate key value violates unique constraint "users_email_key"', {
			code: '23505',
			constraint: 'users_email_key',
			table: 'users',
			column: 'email',
			detail: 'Key (email)=(a@example.com) already exists.',
		});
		const err = toDrizzleQueryError(query, params, cause);

		expect(err).toBeInstanceOf(UniqueConstraintError);
		expect(err).toBeInstanceOf(DrizzleConstraintError);
		expect(err).toBeInstanceOf(DrizzleQueryError);
		expect(is(err, DrizzleQueryError)).toBe(true);
		expect(is(err, UniqueConstraintError)).toBe(true);
		expect((err as UniqueConstraintError).type).toBe('unique_violation');
		expect((err as UniqueConstraintError).constraint).toBe('users_email_key');
		expect((err as UniqueConstraintError).table).toBe('users');
		expect((err as UniqueConstraintError).column).toBe('email');
		expect((err as UniqueConstraintError).code).toBe('23505');
		expect(err.query).toBe(query);
		expect(err.params).toBe(params);
		expect(err.cause).toBe(cause);
		expect(err.message).toBe(`Failed query: ${query}\nparams: ${params}`);
		expect(isUniqueConstraintError(err)).toBe(true);
		expect(isConstraintError(err)).toBe(true);
	});

	test('PostgreSQL not-null (23502), foreign key (23503) and check (23514) map correctly', () => {
		const notNull = toDrizzleQueryError(
			query,
			params,
			driverError('null value in column "name" violates not-null constraint', {
				code: '23502',
				table: 'users',
				column: 'name',
			}),
		);
		expect(notNull).toBeInstanceOf(NotNullConstraintError);
		expect((notNull as NotNullConstraintError).type).toBe('not_null_violation');
		expect((notNull as NotNullConstraintError).column).toBe('name');
		expect(isNotNullConstraintError(notNull)).toBe(true);

		const fk = toDrizzleQueryError(
			query,
			params,
			driverError('insert or update on table "posts" violates foreign key constraint "posts_author_fkey"', {
				code: '23503',
				constraint: 'posts_author_fkey',
				table: 'posts',
				column: 'author_id',
			}),
		);
		expect(fk).toBeInstanceOf(ForeignKeyConstraintError);
		expect((fk as ForeignKeyConstraintError).type).toBe('foreign_key_violation');
		expect((fk as ForeignKeyConstraintError).constraint).toBe('posts_author_fkey');
		expect(isForeignKeyConstraintError(fk)).toBe(true);

		const check = toDrizzleQueryError(
			query,
			params,
			driverError('new row for relation "users" violates check constraint "users_age_check"', {
				code: '23514',
				constraint: 'users_age_check',
				table: 'users',
			}),
		);
		expect(check).toBeInstanceOf(CheckConstraintError);
		expect((check as CheckConstraintError).type).toBe('check_violation');
		expect(isCheckConstraintError(check)).toBe(true);
	});

	test('PostgreSQL column is recovered from `detail` when the driver omits it', () => {
		const err = toDrizzleQueryError(
			query,
			params,
			driverError('duplicate key value violates unique constraint "users_email_key"', {
				code: '23505',
				constraint: 'users_email_key',
				detail: 'Key (email)=(a@example.com) already exists.',
			}),
		);
		expect((err as UniqueConstraintError).column).toBe('email');
	});

	test('PostgreSQL non-constraint SQLSTATE stays a plain DrizzleQueryError', () => {
		const cause = driverError('value too long for type character varying(10)', { code: '22001' });
		const err = toDrizzleQueryError(query, params, cause);
		expect(err).toBeInstanceOf(DrizzleQueryError);
		expect(err).not.toBeInstanceOf(DrizzleConstraintError);
		expect(err.cause).toBe(cause);
	});

	test('MySQL duplicate entry (1062) maps to UniqueConstraintError with table/column', () => {
		const err = toDrizzleQueryError(
			query,
			params,
			driverError("Duplicate entry 'a@example.com' for key 'users.email'", {
				errno: 1062,
				code: 'ER_DUP_ENTRY',
				sqlMessage: "Duplicate entry 'a@example.com' for key 'users.email'",
			}),
		);
		expect(err).toBeInstanceOf(UniqueConstraintError);
		expect((err as UniqueConstraintError).table).toBe('users');
		expect((err as UniqueConstraintError).column).toBe('email');
		expect(isUniqueConstraintError(err)).toBe(true);
	});

	test('MySQL not-null (1048), foreign key (1452) and check (3819) map correctly', () => {
		const notNull = toDrizzleQueryError(
			query,
			params,
			driverError("Column 'name' cannot be null", {
				errno: 1048,
				code: 'ER_BAD_NULL_ERROR',
				sqlMessage: "Column 'name' cannot be null",
			}),
		);
		expect(notNull).toBeInstanceOf(NotNullConstraintError);
		expect((notNull as NotNullConstraintError).column).toBe('name');

		const fk = toDrizzleQueryError(
			query,
			params,
			driverError(
				'Cannot add or update a child row: a foreign key constraint fails (`db`.`posts`, CONSTRAINT `posts_author_fkey` FOREIGN KEY (`author_id`) REFERENCES `users` (`id`))',
				{
					errno: 1452,
					code: 'ER_NO_REFERENCED_ROW_2',
					sqlMessage: 'Cannot add or update a child row: a foreign key constraint fails (`db`.`posts`, CONSTRAINT `posts_author_fkey` FOREIGN KEY (`author_id`) REFERENCES `users` (`id`))',
				},
			),
		);
		expect(fk).toBeInstanceOf(ForeignKeyConstraintError);
		expect((fk as ForeignKeyConstraintError).constraint).toBe('posts_author_fkey');
		expect((fk as ForeignKeyConstraintError).table).toBe('posts');

		const check = toDrizzleQueryError(
			query,
			params,
			driverError("Check constraint 'users_age_check' is violated.", {
				errno: 3819,
				code: 'ER_CHECK_CONSTRAINT_VIOLATED',
				sqlMessage: "Check constraint 'users_age_check' is violated.",
			}),
		);
		expect(check).toBeInstanceOf(CheckConstraintError);
		expect((check as CheckConstraintError).constraint).toBe('users_age_check');
	});

	test('SQLite extended codes map to typed errors with table/column from the message', () => {
		const unique = toDrizzleQueryError(
			query,
			params,
			driverError('UNIQUE constraint failed: users.email', { code: 'SQLITE_CONSTRAINT_UNIQUE' }),
		);
		expect(unique).toBeInstanceOf(UniqueConstraintError);
		expect((unique as UniqueConstraintError).table).toBe('users');
		expect((unique as UniqueConstraintError).column).toBe('email');

		const notNull = toDrizzleQueryError(
			query,
			params,
			driverError('NOT NULL constraint failed: users.name', { code: 'SQLITE_CONSTRAINT_NOTNULL' }),
		);
		expect(notNull).toBeInstanceOf(NotNullConstraintError);
		expect((notNull as NotNullConstraintError).column).toBe('name');

		const fk = toDrizzleQueryError(
			query,
			params,
			driverError('FOREIGN KEY constraint failed', { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }),
		);
		expect(fk).toBeInstanceOf(ForeignKeyConstraintError);

		const check = toDrizzleQueryError(
			query,
			params,
			driverError('CHECK constraint failed: users_age_check', { code: 'SQLITE_CONSTRAINT_CHECK' }),
		);
		expect(check).toBeInstanceOf(CheckConstraintError);
		expect((check as CheckConstraintError).constraint).toBe('users_age_check');
	});

	test('SQLite errno 19 (node:sqlite shape) falls back to message parsing', () => {
		const err = toDrizzleQueryError(
			query,
			params,
			driverError('UNIQUE constraint failed: users.email', { code: 'ERR_SQLITE_ERROR', errno: 19 }),
		);
		expect(err).toBeInstanceOf(UniqueConstraintError);
		expect((err as UniqueConstraintError).column).toBe('email');
	});

	test('unrecognised driver errors stay plain DrizzleQueryError with cause preserved', () => {
		const cause = driverError('connection terminated');
		const err = toDrizzleQueryError(query, params, cause);
		expect(err).toBeInstanceOf(DrizzleQueryError);
		expect(err).not.toBeInstanceOf(DrizzleConstraintError);
		expect(err.cause).toBe(cause);
		expect(isUniqueConstraintError(err)).toBe(false);
		expect(isConstraintError(err)).toBe(false);
	});

	test('non-Error causes produce a plain DrizzleQueryError without a cause', () => {
		const err = toDrizzleQueryError(query, params, 'boom');
		expect(err).toBeInstanceOf(DrizzleQueryError);
		expect(err.cause).toBeUndefined();
	});

	test('type guards reject the wrong subclasses', () => {
		const err = toDrizzleQueryError(
			query,
			params,
			driverError('duplicate key value violates unique constraint "users_email_key"', { code: '23505' }),
		);
		expect(isUniqueConstraintError(err)).toBe(true);
		expect(isNotNullConstraintError(err)).toBe(false);
		expect(isForeignKeyConstraintError(err)).toBe(false);
		expect(isCheckConstraintError(err)).toBe(false);
	});
});
