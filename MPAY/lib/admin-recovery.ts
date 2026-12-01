import { createHash } from 'node:crypto';
import { passwordHash } from './auth';
import { createAccounts } from './ledger';
import type { Database } from './db';

const id = 'MPAY-DEMO-01';
const email = 'compliance@example.test';

export async function recoverAdmin(db: Database, password: string | undefined) {
  if (!password || password.length < 16 || password.length > 128)
    throw new Error('Administrator recovery requires a private password of 16–128 characters.');
  const hash = await passwordHash(password);
  return db.transaction(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(481029)');
    const { rows } = await tx.query<{id:string; email:string; role:string}>(
      'SELECT id,email,role FROM users WHERE id=$1 OR email=$2 FOR UPDATE', [id,email]);
    if (rows.length === 0) {
      await tx.query("INSERT INTO users(id,email,name,password,type,status,role) VALUES($1,$2,'Sandbox Compliance',$3,'personal','verified','admin')", [id,email,hash]);
      await createAccounts(tx,id);
      return 'created';
    }
    if (rows.length !== 1 || rows[0].id !== id || rows[0].email !== email || rows[0].role !== 'admin')
      throw new Error('Administrator identity conflict; recovery refused.');
    await tx.query('UPDATE users SET password=$1 WHERE id=$2 AND role=\'admin\'', [hash,id]);
    await tx.query('DELETE FROM sessions WHERE user_id=$1',[id]);
    await tx.query('DELETE FROM login_attempts WHERE identity=$1',[createHash('sha256').update(email).digest('hex')]);
    return 'recovered';
  });
}
