import React from 'react';
import { ArrowUpRight, Database, Folder, Printer, Settings2, TriangleAlert } from 'lucide-react';
import { useForum } from './ui';
import './upgrade.css';

export function Upgrade() {
  const { t } = useForum();
  return (
    <div className="upgrade-guide">
      <div className="upgrade-heading">
        <h1>{t('Upgrade guide', '升级指南')}</h1>
        <button type="button" className="outline" onClick={() => window.print()}>
          <Printer size={17} aria-hidden />
          {t('Print guide', '打印指南')}
        </button>
      </div>
      <p>
        {t(
          'Upgrade from Free to Commercial and keep your users, posts, memberships and installation ID.',
          '从免费版升级到商业版，保留现有用户、帖子、会员资料和安装 ID。',
        )}
      </p>
      <div className="upgrade-columns">
        <section className="console-surface upgrade-steps">
          <h2>{t('On your server', '服务器升级步骤')}</h2>
          <ol>
            <li>
              <h3>{t('Get the full package', '获取完整运行包')}</h3>
              <p>
                <a className="link" href="https://oswiigo.com/checkout.html" target="_blank" rel="noopener noreferrer">
                  {t('Buy a license', '购买许可证')}
                </a>
                {t(
                  ' and save the full package and license file from the payment confirmation page. The public download contains the Free edition.',
                  '后，在付款成功页下载完整运行包和许可证文件。官网公开下载的是免费版。',
                )}
              </p>
              <p>
                {t('Already have a valid ', '已有有效的 ')}
                <code>.license</code>
                {t(
                  ' file? Use it to download the full package again. Downloading does not bind your license.',
                  ' 文件？可凭原文件重新下载完整运行包。下载不会绑定许可证。',
                )}
              </p>
              <a
                href="https://oswiigo.com/checkout.html#download"
                target="_blank"
                rel="noopener noreferrer"
                className="primary"
              >
                {t('Use existing license', '凭已有许可证下载')}
                <ArrowUpRight size={17} aria-hidden />
              </a>
            </li>
            <li>
              <h3>{t('Stop the forum and back up your data', '停服并备份数据')}</h3>
              <p>
                {t(
                  'Stop the current service and disable automatic restarts. Back up the database, data directory and configuration together. Verify the backup before continuing.',
                  '停止原服务并关闭自动重启。将数据库、数据目录和配置一起备份，确认备份可恢复后再继续。',
                )}
              </p>
            </li>
            <li>
              <h3>{t('Reconnect the existing installation', '沿用原安装数据')}</h3>
              <p>
                {t(
                  'Extract the full package into a new directory. Keep your original configuration and database. Point ',
                  '将完整运行包解压到新目录，保留旧程序。沿用原配置和数据库，将 ',
                )}
                <code>DATA_DIR</code>
                {t(
                  ' to the original data directory using its absolute path. Start only the new service. Never run both instances at once.',
                  ' 指向原数据目录的绝对路径。只启动新服务，两个实例不能同时运行。',
                )}
              </p>
              <p className="upgrade-docker">
                <strong>Docker Compose</strong>
                {t(' · Mount the same named volume at ', ' · 在 ')}
                <code>/app/data</code>
                {t('. Keep the original Compose project name.', ' 挂载原命名卷，保持原 Compose 项目名。')}
              </p>
            </li>
            <li>
              <h3>{t('Check the forum and activate your license', '核对论坛并激活许可证')}</h3>
              <p>
                {t(
                  'Sign in with your existing administrator account. Check your users and topics. In the full package, open ',
                  '使用原管理员账号登录，核对用户和主题。确认无误后，在完整版后台打开 ',
                )}
                <code>/console/license</code>
                {t(', upload your ', '，上传 ')}
                <code>.license</code>
                {t(
                  ' file and select Activate license. First activation binds the license to your original installation ID.',
                  ' 文件并点击「激活许可证」。首次激活会将许可证绑定到原安装 ID。',
                )}
              </p>
            </li>
          </ol>
        </section>
        <aside>
          <section className="console-surface upgrade-backup">
            <h2>{t('Backup checklist', '备份清单')}</h2>
            <dl>
              <div>
                <dt>
                  <Database size={18} aria-hidden />
                  {t('Database', '数据库')}
                </dt>
                <dd>
                  {t(
                    'For SQLite, keep all database files. For PostgreSQL or MySQL, take a separate database backup.',
                    'SQLite 请保留全部数据库文件。PostgreSQL 或 MySQL 需要另外备份数据库。',
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  <Folder size={18} aria-hidden />
                  {t('Data directory', '数据目录')}
                </dt>
                <dd>
                  {t('Copy the entire ', '完整备份 ')}
                  <code>DATA_DIR</code>
                  {t(
                    ', including media, hidden files and local keys.',
                    ' 目录，包括媒体、隐藏文件和本地密钥。',
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  <Settings2 size={18} aria-hidden />
                  {t('Configuration', '配置')}
                </dt>
                <dd>
                  {t('Keep your ', '妥善保存原 ')}
                  <code>.env</code>
                  {t(
                    ' file, service settings and any external keys in a secure location.',
                    ' 文件、服务设置和外部密钥。',
                  )}
                </dd>
              </div>
            </dl>
          </section>
          <section className="upgrade-warning">
            <h2>
              <TriangleAlert size={19} aria-hidden />
              {t('If the setup wizard appears', '如果出现安装向导')}
            </h2>
            <p>
              {t(
                'Stop the new service. Do not initialize the forum again. Check the database connection and data path or volume before restarting.',
                '请停止新服务，不要重新初始化论坛。检查数据库连接和数据目录或挂载卷，确认使用原数据后再启动。',
              )}
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
