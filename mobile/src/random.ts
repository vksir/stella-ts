/**
 * 随机字节：Hermes 不保证有 crypto.randomUUID，退回 Math.random。
 * 只用于请求幂等键与列表 key，不参与任何安全判断（票据由服务端签发）。
 */
export function randomBytes(length: number): string {
	const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
	let out = "";
	for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
	return out;
}
