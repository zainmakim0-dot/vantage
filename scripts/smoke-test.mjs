// End-to-end check against the live project: sign up, sign in, write, read, check privacy, clean up.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createSupabase } from '../lib/supabase.js'
import { supabaseAdmin } from '../lib/supabase-admin.js'

const email = `smoke-${Date.now()}@example.com`
const password = randomBytes(18).toString('base64url')
const noSession = { auth: { persistSession: false, autoRefreshToken: false } }
let userId

const step = (name) => console.log(`ok  ${name}`)

try {
  const user = createSupabase(noSession)
  const signUp = await user.auth.signUp({
    email,
    password,
    options: { data: { display_name: 'Smoke Test' } },
  })
  assert.ifError(signUp.error)
  userId = signUp.data.user.id
  assert.ok(signUp.data.session, 'sign-up should sign the user in straight away (email confirmation is off)')
  step('signed up with email and password')

  const signIn = await user.auth.signInWithPassword({ email, password })
  assert.ifError(signIn.error)
  step('signed in again with the same password')

  const profile = await user.from('profiles').select('display_name').eq('id', userId).single()
  assert.ifError(profile.error)
  assert.equal(profile.data.display_name, 'Smoke Test')
  step('profile row was created automatically')

  const inserted = await user.from('items').insert({ title: 'hello' }).select().single()
  assert.ifError(inserted.error)
  assert.equal(inserted.data.owner_id, userId)
  step('wrote a row as the user')

  const mine = await user.from('items').select('id, title')
  assert.ifError(mine.error)
  assert.equal(mine.data.length, 1)
  step('read the row back')

  const stranger = createSupabase(noSession)
  const theirs = await stranger.from('items').select('id')
  assert.equal(theirs.data?.length ?? 0, 0, 'a signed-out visitor must not see any rows')
  step('signed-out visitor sees nothing')

  console.log('\nAll checks passed.')
} finally {
  if (userId) {
    const removed = await supabaseAdmin.auth.admin.deleteUser(userId)
    if (removed.error) console.error('Could not delete the test user:', removed.error.message)
    else console.log('cleaned up the test user')
  }
}
