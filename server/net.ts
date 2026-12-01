import { networkInterfaces } from 'node:os'

export const PORT = Number(process.env.PORT ?? 5180)

/** 같은 와이파이의 학생 기기가 접속할 수 있는 주소 (가상 어댑터는 뒤로) */
export function lanUrls(): { name: string; url: string }[] {
  const out: { name: string; url: string; rank: number }[] = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal || i.address.startsWith('169.254.')) continue
      const virtual = /vethernet|virtual|vmware|wsl|hyper-v|docker|tailscale|zerotier|bluetooth/i.test(name)
      out.push({ name, url: `http://${i.address}:${PORT}`, rank: (virtual ? 10 : 0) + (/wi-?fi|wlan|무선/i.test(name) ? 0 : 1) })
    }
  }
  return out.sort((a, b) => a.rank - b.rank).map(({ name, url }) => ({ name, url }))
}
