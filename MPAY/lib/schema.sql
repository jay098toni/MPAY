CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password text NOT NULL,
  type text NOT NULL CHECK (type IN ('personal','business')),
  status text NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified','submitted','verified','rejected')),
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS verification_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  documents text[] NOT NULL CHECK (cardinality(documents)=2 AND documents[1] <> documents[2]),
  decision text CHECK (decision IN ('verified','rejected')),
  reviewer text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_request ON verification_requests(user_id) WHERE decision IS NULL;

CREATE TABLE IF NOT EXISTS accounts (
  id text PRIMARY KEY,
  owner text REFERENCES users(id),
  currency text NOT NULL CHECK (currency IN ('VUV','AUD','USD','EUR')),
  bucket text NOT NULL CHECK (bucket IN ('available','pending','system')),
  balance bigint NOT NULL DEFAULT 0,
  UNIQUE (owner,currency,bucket),
  UNIQUE (id,currency),
  CHECK ((bucket='system' AND owner IS NULL) OR (bucket<>'system' AND owner IS NOT NULL AND balance>=0))
);

CREATE TABLE IF NOT EXISTS journals (
  id text PRIMARY KEY,
  actor text NOT NULL REFERENCES users(id),
  key text NOT NULL,
  fingerprint text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('deposit','transfer','bank','convert','settlement')),
  label text NOT NULL,
  reference text REFERENCES journals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor,key),
  CHECK ((kind='settlement') = (reference IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_settlement ON journals(reference) WHERE kind='settlement';

CREATE TABLE IF NOT EXISTS postings (
  journal_id text NOT NULL REFERENCES journals(id),
  account_id text NOT NULL,
  currency text NOT NULL,
  amount bigint NOT NULL CHECK (amount<>0),
  PRIMARY KEY(journal_id,account_id),
  FOREIGN KEY(account_id,currency) REFERENCES accounts(id,currency)
);
CREATE INDEX IF NOT EXISTS postings_account ON postings(account_id);

CREATE OR REPLACE FUNCTION deny_journal_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Financial journals are immutable';
END;
$$;

CREATE OR REPLACE FUNCTION apply_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM journals WHERE id=NEW.journal_id AND xmin::text=pg_current_xact_id()::xid::text) THEN
    RAISE EXCEPTION 'Postings must be inserted with their journal';
  END IF;
  UPDATE accounts SET balance=balance+NEW.amount WHERE id=NEW.account_id;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION validate_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM postings WHERE journal_id=NEW.id)
    OR EXISTS (SELECT 1 FROM postings WHERE journal_id=NEW.id GROUP BY currency HAVING count(*)<2 OR sum(amount)<>0)
  THEN RAISE EXCEPTION 'Unbalanced journal'; END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER immutable_journals BEFORE UPDATE OR DELETE ON journals
FOR EACH ROW EXECUTE FUNCTION deny_journal_mutation();
CREATE OR REPLACE TRIGGER immutable_postings BEFORE UPDATE OR DELETE ON postings
FOR EACH ROW EXECUTE FUNCTION deny_journal_mutation();
CREATE OR REPLACE TRIGGER immutable_journals_truncate BEFORE TRUNCATE ON journals
FOR EACH STATEMENT EXECUTE FUNCTION deny_journal_mutation();
CREATE OR REPLACE TRIGGER immutable_postings_truncate BEFORE TRUNCATE ON postings
FOR EACH STATEMENT EXECUTE FUNCTION deny_journal_mutation();
CREATE OR REPLACE TRIGGER apply_posting BEFORE INSERT ON postings
FOR EACH ROW EXECUTE FUNCTION apply_posting();
DROP TRIGGER IF EXISTS balanced_journal ON journals;
CREATE CONSTRAINT TRIGGER balanced_journal AFTER INSERT ON journals
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_journal();

CREATE TABLE IF NOT EXISTS login_attempts (
  identity text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL
);
