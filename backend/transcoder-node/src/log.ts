type Level = 'INFO' | 'WARN' | 'ERROR';

const write = (level: Level) => (msg: string, fields: Record<string, unknown> = {}) => {
  const safe = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v instanceof Error ? v.message : v]));
  console.log(JSON.stringify({ time: new Date().toISOString(), level, msg, ...safe }));
};

/** JSON 한 줄 로그 (Loki에서 항목별로 찾기 위해 Go 버전과 같은 모양) */
export const log = { info: write('INFO'), warn: write('WARN'), error: write('ERROR') };
