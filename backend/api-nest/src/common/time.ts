const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });

/** 한국 시간 기준 날짜 (yyyy-MM-dd) */
export const seoulDate = (at = new Date()): string => format.format(at);
