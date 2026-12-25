import React, { useEffect, useRef, useState } from 'react';
import {
  Brand,
  Language,
  ThemePicker,
  SiteFields,
  Credentials,
  useForum,
  api,
  useAction,
  ErrorNote,
} from './ui';
import { ArrowRight, Check, CircleCheck, Database, HardDrive, LockKeyhole, Server } from 'lucide-react';
import { SiteIconEditor, saveIcon } from './SiteIconEditor';
import './setup.css';

function environmentReady(info) {
  return info?.ready && info.origin === location.origin;
}

const engines = {
  sqlite: { name: 'SQLite', Icon: HardDrive },
  postgresql: { name: 'PostgreSQL', Icon: Database, port: 5432 },
  mysql: { name: 'MySQL', Icon: Server, port: 3306 },
};
const loopback = (host) => ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(host.trim().toLowerCase());
const safeOrigin = location.protocol === 'https:' || loopback(location.hostname);

function initialDatabase(engine) {
  if (engine === 'sqlite') return { engine };
  return {
    engine,
    host: '',
    port: engines[engine].port,
    username: '',
    password: '',
    database: '',
    ssl: 'verify-full',
  };
}

function databaseInput(values) {
  if (values.engine === 'sqlite') return { engine: 'sqlite' };
  return {
    ...values,
    host: values.host.trim().replace(/^\[::1\]$/, '::1'),
    port: Number(values.port),
    database: values.database.trim(),
    ssl: loopback(values.host) ? values.ssl : 'verify-full',
  };
}

function ConnectionFields({ values, change }) {
  const { t } = useForum();
  const local = loopback(values.host);
  function bind(name) {
    return {
      name,
      required: true,
      autoComplete: 'off',
      spellCheck: false,
      autoCapitalize: 'none',
      value: values[name],
      onChange: ({ target: { value } }) => {
        const next = { ...values, [name]: value };
        if (!loopback(next.host)) next.ssl = 'verify-full';
        change(next);
      },
    };
  }
  return (
    <div className="connection-fields">
      <div className="connection-server">
        <label>
          {t('Host', '主机地址')}
          <input {...bind('host')} placeholder="db.example.com" maxLength={253} />
        </label>
        <label>
          {t('Port', '端口')}
          <input {...bind('port')} type="number" inputMode="numeric" min={1} max={65535} />
        </label>
      </div>
      <label>
        {t('Database name', '数据库名')}
        <input {...bind('database')} maxLength={63} placeholder="oswiigo_forum" />
      </label>
      <label>
        {t('TLS encryption', 'TLS 加密')}
        <select {...bind('ssl')} disabled={!local} aria-describedby="db-tls-hint">
          <option value="verify-full">{t('Verify certificate and host', '验证证书和主机名')}</option>
          {local && <option value="disable">{t('Off · loopback only', '关闭 · 仅限本机回环')}</option>}
        </select>
      </label>
      <small id="db-tls-hint">
        {local
          ? t('Only loopback connections can use unencrypted traffic.', '仅本机回环地址可关闭 TLS 加密。')
          : t(
              'For remote servers, use the hostname on the TLS certificate.',
              '连接远程服务器时，请使用 TLS 证书对应的主机名。',
            )}
      </small>
      <label>
        {t('Database username', '数据库用户名')}
        <input {...bind('username')} maxLength={256} />
      </label>
      <label>
        {t('Database password', '数据库密码')}
        <input {...bind('password')} type="password" maxLength={1024} />
      </label>
      <small>
        {t(
          'Saved credentials are encrypted on the server. Keep the data directory private.',
          '数据库凭据会加密保存在服务器上，请妥善保护数据目录。',
        )}
      </small>
    </div>
  );
}

function DatabaseStep({ values, change, token, setToken, blocked, busy }) {
  const { t, state } = useForum();
  const { engine } = values;
  const locked = state.databaseLocked;
  return (
    <fieldset className="database-step" disabled={busy}>
      <legend>{t('Database', '数据库')}</legend>
      {locked ? (
        <div className="database-fixed">
          <LockKeyhole size={19} aria-hidden />
          <div>
            <strong>{engines[engine].name}</strong>
            <small>
              {t(
                'Configured on the server. You can test the connection here.',
                '数据库已由服务器指定，可在此测试连接。',
              )}
            </small>
          </div>
        </div>
      ) : (
        <>
          <div className="database-options">
            {Object.entries(engines).map(([key, { name, Icon }]) => (
              <label key={key}>
                <input
                  type="radio"
                  name="engine"
                  value={key}
                  checked={engine === key}
                  onChange={() => change(initialDatabase(key))}
                />
                <Icon size={20} aria-hidden />
                {name}
              </label>
            ))}
          </div>
          {blocked ? (
            <ErrorNote
              error={t(
                'Open this page over HTTPS or on localhost before entering database credentials.',
                '请通过 HTTPS 或本机 localhost 打开安装页，再填写数据库凭据。',
              )}
            />
          ) : engine === 'sqlite' ? (
            <small>
              {t(
                'SQLite stores your forum in a local file on a single server.',
                '适用于单机部署。SQLite 将论坛数据保存在本地文件中，无需安装数据库服务。',
              )}
            </small>
          ) : (
            <>
              <small>
                {t(
                  'Use an existing, empty database on your ' +
                    engines[engine].name +
                    ' server. The forum needs permission to create tables.',
                  '请在现有 ' +
                    engines[engine].name +
                    ' 服务器上准备一个独立的空数据库，并授予创建表的权限。',
                )}
              </small>
              <ConnectionFields values={values} change={change} />
            </>
          )}
        </>
      )}
      {state.requiresToken && !blocked && (
        <label className="setup-token">
          {t('Setup token', '安装密钥')}
          <input
            type="password"
            name="token"
            required
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <small>
            {t(
              'Use SETUP_TOKEN or the setup-token file in your server’s data directory.',
              '使用服务器的 SETUP_TOKEN 或数据目录下 setup-token 文件中的密钥。',
            )}
          </small>
        </label>
      )}
    </fieldset>
  );
}

function ServerCheck({ info }) {
  const { t } = useForum();
  const rows = [
    [
      info?.runtime,
      t('Application server', '应用服务'),
      [info?.runtime, info?.system].filter(Boolean).join(' · '),
    ],
    [info?.origin === location.origin, t('Site address', '站点地址'), location.origin],
    [info?.assets, t('Website files', '网站文件'), t('Read access', '可读取')],
    [info?.data, t('Private data directory', '私有数据目录'), t('Read and write', '可读写')],
    [info?.media, t('Media directory', '媒体目录'), t('Read and write', '可读写')],
  ];
  return (
    <div className="server-check">
      <p>
        {t(
          'The Go server is included. Check the address and permissions before creating the database.',
          '安装包已包含 Go 服务。请先确认站点地址和目录权限，再创建数据库。',
        )}
      </p>
      <ul>
        {rows.map(([ok, label, value]) => (
          <li key={label} data-pass={!!ok}>
            {ok ? <CircleCheck aria-hidden size={18} /> : <LockKeyhole aria-hidden size={18} />}
            <strong>{label}</strong>
            <span>{ok ? value : t('Check required', '需要检查')}</span>
          </li>
        ))}
      </ul>
      {!environmentReady(info) && (
        <div role="alert" className="error">
          {t(
            'Verify the public address and proxy settings. Give the service account read access to the application and write access to the private data and media directories. Restart the service and check again.',
            '检查站点地址与代理设置。请为服务账号授予程序读取权限以及私有数据和媒体目录的写入权限，重启服务后重新检查。',
          )}
        </div>
      )}
      {!safeOrigin && (
        <div className="note">
          {t(
            'This connection uses HTTP. Use HTTPS before entering private information.',
            '当前连接为 HTTP，输入敏感信息前请改用 HTTPS。',
          )}
        </div>
      )}
      <details>
        <summary>{t('Server setup instructions', '服务器配置说明')}</summary>
        <ol>
          <li>
            {t(
              'Run ./start.sh from the extracted folder. No separate Go installation is needed.',
              '在解压目录运行 ./start.sh，无需另装 Go。',
            )}
          </li>
          <li>
            {t(
              'Point the domain to the server. Forward the original Host header to the service port and set PUBLIC_ORIGIN to the public address.',
              '将域名解析到服务器，配置反向代理向服务端口转发原始 Host，并将 PUBLIC_ORIGIN 设置为站点公开地址。',
            )}
          </li>
          <li>
            {t(
              'Keep the application files read-only and the data directory private. Never serve the entire extracted folder as a static website.',
              '程序文件可设为只读。数据目录必须私有，请勿将整个解压目录作为静态网站公开。',
            )}
          </li>
          <li>
            {t(
              'SQLite is built in. For PostgreSQL or MySQL, prepare an empty database and an account that can create tables.',
              '已内置 SQLite。若使用 PostgreSQL 或 MySQL，请准备空数据库和有建表权限的账号。',
            )}
          </li>
        </ol>
      </details>
    </div>
  );
}
export function Setup() {
  const { t, state, setState, navigate } = useForum();
  const [step, setStep] = useState(-1);
  const [draft, setDraft] = useState();
  const [reading, setReading] = useState(false);
  const [site, setSite] = useState({
    name: 'OswiiGo Forum',
    description: '',
    language: 'en',
    multilingual: true,
    registrationMode: 'open',
    theme: 'ocean',
  });
  const { run, busy, error, setError } = useAction();
  const [database, setDatabase] = useState(() => initialDatabase(state.database || 'sqlite'));
  const [token, setToken] = useState('');
  const [installed, setInstalled] = useState(false);
  const engine = engines[database.engine].name;
  const blocked = step === 0 && !safeOrigin && !state.databaseLocked && database.engine !== 'sqlite';
  const steps = [
    t('Server', '服务器'),
    t('Database', '数据库'),
    t('Community', '社区信息'),
    t('Appearance', '外观'),
    t('Admin', '管理员'),
  ];
  const headings = [
    t('Check your server', '检查服务器环境'),
    t('Choose your database', '选择数据库'),
    t('Set up your community', '配置社区'),
    t('Customize your forum', '自定义论坛外观'),
    t('Create your administrator account', '创建管理员账号'),
  ];
  const heading = useRef(null);
  const form = useRef(null);
  useEffect(() => {
    heading.current.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [step]);
  useEffect(() => {
    if (error) form.current.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  function changeDatabase(next) {
    setError('');
    setDatabase(next);
  }

  function submit(e) {
    e.preventDefault();
    if (busy || blocked || reading || installed) return;
    if (step === -1) {
      if (environmentReady(state.environment)) setStep(0);
      else location.reload();
      return;
    }
    if (step === 1 || step === 2) {
      setStep(step + 1);
      return;
    }
    const input = step === 3 ? Object.fromEntries(new FormData(e.currentTarget)) : {};
    if (step === 3) {
      if (input.password !== input.repeat) {
        setError(t('The passwords do not match.', '两次输入的密码不一致。'));
        return;
      }
      delete input.repeat;
    }
    // Keep setup credentials only in this wizard. Never override a server-managed database.
    const config = {};
    if (state.requiresToken) config.token = token;
    if (!state.databaseLocked) config.database = databaseInput(database);
    run(async () => {
      let result;
      try {
        if (step === 0) {
          const test = await api('setup/database', 'POST', config);
          if (!test.ok || test.database !== database.engine) {
            setError(
              t(
                'The server selected a different database. Reload the installer.',
                '数据库配置已变更，请重新加载安装页。',
              ),
            );
            return;
          }
          setStep(1);
          return;
        }
        result = await api('setup', 'POST', { ...site, ...input, ...config });
      } catch (e) {
        // Keep server and driver details out of the installer.
        const errors = {
          invalid_database: t(
            'Check the host, port, database name, credentials and TLS settings.',
            '请检查主机、端口、数据库名、凭据和 TLS 设置。',
          ),
          database_in_use: t(
            'This database is not empty or is already in use. Choose a dedicated empty database.',
            '数据库非空或已被占用。请选择单独的空数据库。',
          ),
          database_unavailable: t(
            'Connection failed. Check the database server, credentials and TLS certificate.',
            '连接失败，请检查数据库服务、账号密码和 TLS 证书。',
          ),
          invalid_token: t('Check your setup token and try again.', '安装密钥不正确，请检查后重试。'),
          already_installed: t(
            'This forum has already been installed. Reload to open it.',
            '论坛已完成安装，请重新加载页面。',
          ),
        };
        if (e.error === 'already_installed') setInstalled(true);
        else if (Object.hasOwn(errors, e.error)) setStep(0);
        if (e.error === 'invalid_token') setToken('');
        if (e.error === 'rate_limited' || (step === 3 && e.error === 'invalid_input')) throw e;
        setError(
          errors[e.error] ||
            t('The request failed. Check the server and try again.', '请求失败，请检查服务器后重试。'),
        );
        return;
      }
      try {
        result = await saveIcon(draft, result);
        navigate('/#/', true);
      } catch {
        // The administrator exists now. Retrying the installer would lose that fact.
        navigate('/console/general', true);
        alert(
          t(
            'The forum is ready. The icon could not be saved. Upload it again in Administration → General.',
            '论坛已创建。图标未保存，请在管理后台的基本设置中重新上传。',
          ),
        );
      }
      setState(result);
    });
  }
  return (
    <div className="welcome setup-wizard" data-theme={site.theme}>
      <section className="setup">
        <div className="bar">
          <Brand logoUrl={draft} />
          <Language />
        </div>
        <ol className="steps" aria-label={t('Installation progress', '安装进度')}>
          {steps.map((label, i) => (
            <li
              key={i}
              className={step + 1 >= i ? 'current' : ''}
              aria-current={step + 1 === i ? 'step' : undefined}
            >
              <span>{step + 1 > i ? <Check size={17} /> : i + 1}</span>
              {label}
            </li>
          ))}
        </ol>
        <h1 ref={heading} tabIndex={-1}>
          {step === 0 && state.databaseLocked ? t('Check your database', '检查数据库') : headings[step + 1]}
        </h1>
        <form ref={form} method="post" autoComplete="off" onSubmit={submit} key={step}>
          {step === -1 && <ServerCheck info={state.environment} />}
          {step === 0 && (
            <DatabaseStep
              values={database}
              change={changeDatabase}
              token={token}
              setToken={(value) => {
                setError('');
                setToken(value);
              }}
              blocked={blocked}
              busy={busy || installed}
            />
          )}
          {step === 1 && (
            <>
              <div className="setup-tested" role="status">
                <CircleCheck size={17} aria-hidden />
                {t(engine + ' connection verified', engine + ' 连接测试通过')}
              </div>
              <SiteFields site={site} change={(patch) => setSite({ ...site, ...patch })} />
            </>
          )}
          {step === 2 && (
            <>
              <SiteIconEditor
                draft={draft}
                change={setDraft}
                reading={reading}
                setReading={setReading}
                busy={busy}
              />
              <h2>{t('Choose a default style', '选择默认风格')}</h2>
              <ThemePicker value={site.theme} onChange={(theme) => setSite({ ...site, theme })} />
              <small>
                {t(
                  'You can change this later in Administration → Appearance.',
                  '安装后可在管理后台的「外观」中随时更改。',
                )}
              </small>
            </>
          )}
          {step === 3 && (
            <>
              <Credentials create />
              <label>
                {t('Repeat password', '确认密码')}
                <input type="password" required name="repeat" autoComplete="new-password" />
              </label>
              <p className="note">
                <Database size={19} aria-hidden />
                {t(
                  'Create the administrator and default categories in ' + engine + '. Setup will then close.',
                  '将在 ' + engine + ' 中创建管理员和默认版块。完成后安装入口自动关闭。',
                )}
              </p>
            </>
          )}
          <ErrorNote error={error} />
          <div className="actions">
            {step >= 0 && !installed && (
              <button
                type="button"
                className="outline"
                disabled={busy || reading}
                onClick={() => {
                  setStep(step - 1);
                  setError('');
                }}
              >
                {t('Back', '上一步')}
              </button>
            )}
            {installed ? (
              <button type="button" className="primary" onClick={() => location.replace('/')}>
                {t('Reload', '重新加载')}
              </button>
            ) : (
              <button className="primary" disabled={busy || reading || blocked}>
                {step === -1 && !environmentReady(state.environment)
                  ? t('Check again', '重新检查')
                  : busy
                    ? step === 0
                      ? t('Testing…', '测试中…')
                      : t('Creating…', '正在创建…')
                    : step === 0
                      ? t('Test and continue', '测试连接并继续')
                      : step === 3
                        ? t('Create forum', '创建论坛')
                        : t('Continue', '继续')}
                <ArrowRight size={18} aria-hidden />
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
