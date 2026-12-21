/**
 * Claude Code CLI のログイン状態（`claude auth status`）。
 * ログインそのものは CLI が行う（Iolite はログイン画面を持たない。claude.ai のログインを自作アプリに組み込むことは規約で認められていないため）。
 * CLI の出力にはメールアドレスや組織の ID も入る。使うのはログインの有無・方法・プランと、メニューに出すメールアドレスだけ
 * （メールアドレスはその場の表示だけに使い、セーブデータや設定には保存しない。組織の ID は使わない）。
 */
import { execFile } from 'node:child_process';
import { resolveClaudeBinary } from './resolve-binary.ts';

export interface AgentAuthStatus {
  /** CLI が見つかったか */
  installed: boolean;
  loggedIn: boolean;
  /** claude.ai（サブスクリプション）／ API キーなど */
  authMethod?: string;
  /** 表示用のプラン名（Max・Pro など） */
  plan?: string;
  /** ログインしているアカウントのメールアドレス（メニューの表示だけに使い、保存しない） */
  email?: string;
  /** 状態を取れなかったときの理由 */
  error?: string;
}

const PLAN_LABELS: Record<string, string> = {
  max_20x: 'Max 20x',
  max_5x: 'Max 5x',
  max: 'Max',
  pro: 'Pro',
  team: 'Team',
  enterprise: 'Enterprise',
};

/** `claude auth status` の JSON から必要な所だけ取る */
export function parseAuthStatus(stdout: string): Omit<AgentAuthStatus, 'installed'> {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return { loggedIn: false, error: 'ログイン状態を読み取れませんでした' };
  }
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const tier = str(data['planTier']) ?? str(data['subscriptionType']);
  return {
    loggedIn: data['loggedIn'] === true,
    authMethod: str(data['authMethod']),
    plan: tier ? (PLAN_LABELS[tier] ?? tier) : undefined,
    ...(str(data['email']) ? { email: str(data['email']) } : {}),
  };
}

export function claudeAuthStatus(binaryPath = resolveClaudeBinary()): Promise<AgentAuthStatus> {
  if (!binaryPath) return Promise.resolve({ installed: false, loggedIn: false });
  return new Promise((resolve) => {
    // ログインしていないと終了コードが 1 になるが、JSON は出るので中身で判断する
    execFile(binaryPath, ['auth', 'status'], { timeout: 20_000, windowsHide: true }, (err, stdout) => {
      if (stdout.trim()) {
        resolve({ installed: true, ...parseAuthStatus(stdout) });
      } else {
        resolve({ installed: true, loggedIn: false, error: err?.message ?? 'ログイン状態を取得できませんでした' });
      }
    });
  });
}

/** CLI がログインしていないときに返す文言か */
export const isNotLoggedInMessage = (text: string) => /not logged in|please run \/login/i.test(text);
