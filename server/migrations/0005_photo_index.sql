-- What photo search knows about each picture, one row per account and node.
--
-- The server never looks inside a picture. A signed in client does that on its
-- own hardware and stores the result here, so the work is done once and every
-- other device of the same account can search straight away.
--
-- Rows belong to the account that wrote them and are never shown to another
-- one, including for a file both can open: faces and the names given to them
-- are personal. node_id carries no foreign key because files on a dataset are
-- addressed by path and have no row in nodes.

CREATE TABLE IF NOT EXISTS photo_index (
  user_id    TEXT    NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  node_id    TEXT    NOT NULL,
  data       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, node_id)
) WITHOUT ROWID;

-- names of people and houses, and the account's own choices
CREATE TABLE IF NOT EXISTS photo_state (
  user_id    TEXT    PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  data       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL
);
