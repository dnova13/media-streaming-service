'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const [form, setForm] = useState({ email: '', password: '', displayName: '', handle: '' });
  const [error, setError] = useState('');
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api(`/api/auth/${mode}`, { method: 'POST', json: mode === 'login' ? { email: form.email, password: form.password } : form });
      location.href = '/';
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <form onSubmit={submit} className="form narrow">
      <h1>{mode === 'login' ? '로그인' : '회원가입'}</h1>
      <label>
        이메일
        <input type="email" value={form.email} onChange={set('email')} required />
      </label>
      <label>
        비밀번호
        <input type="password" value={form.password} onChange={set('password')} required minLength={mode === 'signup' ? 8 : 1} />
      </label>
      {mode === 'signup' && (
        <>
          <label>
            표시 이름
            <input value={form.displayName} onChange={set('displayName')} required maxLength={50} />
          </label>
          <label>
            채널 핸들 (영문 소문자, 숫자, _ 3~30자)
            <input value={form.handle} onChange={set('handle')} required pattern="[a-z0-9_]{3,30}" />
          </label>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <button className="btn">{mode === 'login' ? '로그인' : '가입하기'}</button>
      <p className="muted">
        {mode === 'login' ? <a href="/signup">계정 만들기</a> : <a href="/login">이미 계정이 있나요?</a>}
      </p>
    </form>
  );
}
