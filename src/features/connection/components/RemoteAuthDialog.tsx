import { useState } from 'react';

import type { AuthMethod } from '@/shared/types';
import { Button } from '@/ui/Button';
import { Checkbox } from '@/ui/Checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/ui/Dialog';
import { Input } from '@/ui/Input';
import { Radio } from '@/ui/Radio';

import { testRemoteConnection } from '../api/connectionApi';

interface RemoteAuthDialogProps {
  isOpen: boolean;
  host: string;
  port: number;
  username: string;
  onCancel: () => void;
  /**
   * 凭据提交。`remember` 决定是否写进 `sessions.json`（D1：默认不记住）。
   *
   * 失败时**必须**抛出：对话框据此保留输入并显示错误（凭据写入的唯一落点是
   * `set_remote_project_auth` 命令，禁止「UI 认为成功、后端没有」的半态）。
   */
  onSuccess: (auth: AuthMethod, remember: boolean) => void | Promise<unknown>;
}

export function RemoteAuthDialog({
  isOpen,
  host,
  port,
  username,
  onCancel,
  onSuccess,
}: RemoteAuthDialogProps) {
  const [authType, setAuthType] = useState<'password' | 'key'>('password');
  const [password, setPassword] = useState('');
  const [keyPath, setKeyPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [saveCredentials, setSaveCredentials] = useState(false);

  const reset = () => {
    setAuthType('password');
    setPassword('');
    setKeyPath('');
    setError(null);
    setConnecting(false);
    setSaveCredentials(false);
  };

  const handleCancel = () => {
    reset();
    onCancel();
  };

  const handleConnect = async () => {
    const auth: AuthMethod =
      authType === 'password' ? { Password: password } : { KeyFile: keyPath };

    setError(null);
    setConnecting(true);
    try {
      await testRemoteConnection(host, port, username, auth);
      // 先写回后端（唯一真相），成功后才关闭对话框 —— 失败保留输入，用户可直接重试。
      await onSuccess(auth, saveCredentials);
      reset();
    } catch (err) {
      setError(`Authentication failed: ${err}`);
    } finally {
      setConnecting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleCancel()}>
      <DialogContent className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle>Authentication Required</DialogTitle>
        </DialogHeader>
        <p className="text-[13px] text-text-secondary mb-3">
          {username}@{host}:{port}
        </p>

        {error && (
          <p className="text-accent-red bg-accent-red/10 border border-accent-red rounded-md p-3 mb-4 text-[13px]">
            {error}
          </p>
        )}

        <span className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide">
          Auth Type
        </span>
        <div className="flex gap-5 mb-4">
          <Radio checked={authType === 'password'} onChange={() => setAuthType('password')}>
            Password
          </Radio>
          <Radio checked={authType === 'key'} onChange={() => setAuthType('key')}>
            Key File
          </Radio>
        </div>

        {authType === 'password' ? (
          <>
            <label
              htmlFor="remote-auth-password"
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
            >
              Password
            </label>
            <Input
              id="remote-auth-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !connecting && handleConnect()}
              placeholder="••••••••"
            />
          </>
        ) : (
          <>
            <label
              htmlFor="remote-auth-key-path"
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
            >
              Key File Path
            </label>
            <Input
              id="remote-auth-key-path"
              type="text"
              value={keyPath}
              onChange={(e) => setKeyPath(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !connecting && handleConnect()}
              placeholder="~/.ssh/id_rsa"
            />
          </>
        )}

        <div className="mt-3.5">
          <Checkbox
            checked={saveCredentials}
            onCheckedChange={(checked) => setSaveCredentials(!!checked)}
            label="Remember credentials (stored locally in plain text)"
          />
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={handleCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleConnect}
            disabled={connecting || (authType === 'password' ? !password : !keyPath)}
          >
            {connecting ? 'Connecting...' : 'Connect'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
