import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect, migrate } from '../lib/db';
import { authenticate, register, createSession, session } from '../lib/auth';
import { recoverAdmin } from '../lib/admin-recovery';

test('admin recovery creates, rotates and preserves customers', async () => {
  const db = await connect(undefined, 'memory://');
  try {
    await migrate(db);
    const customer = await register(db,{email:'customer@example.test',name:'Customer',type:'personal',password:'fictional-customer-password'});
    await assert.rejects(recoverAdmin(db,'short'));
    assert.equal(await recoverAdmin(db,'fictional-admin-password-one'),'created');
    const admin = await authenticate(db,{email:'compliance@example.test',password:'fictional-admin-password-one'});
    assert.equal(admin.role,'admin');
    const token = await createSession(db,admin.id);
    assert.equal(await recoverAdmin(db,'fictional-admin-password-two'),'recovered');
    assert.equal(await session(db,token),null);
    await assert.rejects(authenticate(db,{email:'compliance@example.test',password:'fictional-admin-password-one'}));
    assert.equal((await authenticate(db,{email:'compliance@example.test',password:'fictional-admin-password-two'})).id,admin.id);
    assert.equal((await authenticate(db,{email:'customer@example.test',password:'fictional-customer-password'})).id,customer.id);
  } finally { await db.close(); }
});
test('recovery refuses a customer using the reserved email', async () => {
  const db = await connect(undefined,'memory://');
  try {
    await migrate(db);
    const customer = await register(db,{email:'compliance@example.test',name:'Customer',type:'personal',password:'fictional-customer-password'});
    await assert.rejects(recoverAdmin(db,'fictional-admin-password-one'),/identity conflict/);
    assert.equal((await authenticate(db,{email:'compliance@example.test',password:'fictional-customer-password'})).id,customer.id);
  } finally { await db.close(); }
});
