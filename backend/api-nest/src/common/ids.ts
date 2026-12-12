import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_'; // 64자라서 나머지 연산이 치우치지 않는다

const random = (length: number) => Array.from(randomBytes(length), (b) => ALPHABET[b % ALPHABET.length]).join('');

/** 영상 ID: URL에 안전한 11자 (추측 불가) */
export const newVideoId = () => random(11);

/** 스트림 키 등 비밀 토큰 */
export const newSecret = (length = 32) => random(length);
