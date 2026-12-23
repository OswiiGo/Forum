// Only private, static SQL templates from forum modules are compiled. Never
// substitute values into the SQL text. Both drivers bind all user data.
const aliases = new Map(
  'registrationOpen registrationMode logoUrl topicCount createdAt expiresAt usedAt revokedAt userId'
    .split(' ')
    .map((s) => [s.toLowerCase(), s]),
);

export function present(row, pg) {
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    result[pg ? aliases.get(key) || key : key] = value;
  }
  return result;
}

export function compile(source, pg) {
  let sql = source.trim();
  let selectInvite;
  if (sql.startsWith('INSERT OR REPLACE INTO site_logo')) {
    sql =
      sql.replace('INSERT OR REPLACE', 'INSERT') +
      (pg
        ? ' ON CONFLICT (id) DO UPDATE SET digest=EXCLUDED.digest,mime=EXCLUDED.mime,content=EXCLUDED.content'
        : ' ON DUPLICATE KEY UPDATE digest=VALUES(digest),mime=VALUES(mime),content=VALUES(content)');
  }
  const generated = /^INSERT INTO (users|categories|topics|replies|moderator_grants)\b/i.test(sql);
  if (pg) {
    if (generated) sql += ' RETURNING id';
    sql = sql
      .replace(/instr\(lower\((t\.(?:title|body))\),lower\(:q\)\)/g, 'strpos(lower($1),lower(:q))>0')
      .replace(/instr\((name_key|email),:q\)/g, 'strpos($1,:q)>0')
      .replace('LIMIT -1 OFFSET 12', 'OFFSET 12');
  } else {
    sql = sql.replace("'/api/logo/' || digest", "CONCAT('/api/logo/',digest)");
    if (sql.startsWith('INSERT INTO invites') && sql.includes(' RETURNING ')) {
      const [insert, fields] = sql.split(' RETURNING ');
      sql = insert;
      selectInvite = 'SELECT ' + fields + ' FROM invites WHERE id=?';
    }
    if (sql.startsWith('DELETE FROM sessions WHERE user_id=? AND digest IN')) {
      sql =
        'DELETE FROM sessions WHERE user_id=? AND digest IN (SELECT digest FROM (SELECT digest FROM sessions WHERE user_id=? ORDER BY expires_at DESC,digest DESC LIMIT 18446744073709551615 OFFSET 12) AS older)';
    }
  }
  if (sql.includes('(likes + replies) DESC')) {
    const [columns, order] = sql.split(' ORDER BY t.pinned DESC, ');
    sql =
      'SELECT * FROM (' +
      columns +
      ') AS ranked ORDER BY pinned DESC, ' +
      order.replace('t.id DESC', 'id DESC');
  }
  let next = 0;
  const keys = [];
  sql = sql.replace(/'(?:''|[^'])*'|:([A-Za-z_]\w*)|\?/g, (token, name) => {
    if (token.startsWith("'")) return token;
    keys.push(name || next++);
    return pg ? '$' + keys.length : '?';
  });
  return {
    sql,
    generated,
    selectInvite,
    bind(args) {
      return keys.map((key) => {
        const value = typeof key === 'number' ? args[key] : args[0][key];
        if (value === undefined) throw new Error('Missing SQL parameter');
        return value instanceof Uint8Array ? Buffer.from(value) : value;
      });
    },
  };
}
