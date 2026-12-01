// 원본 PDF를 그대로 두고 첫 쪽 오른쪽 위에 QR과 코드만 찍는다
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import QRCode from 'qrcode'

export async function stampedPdf(bytes: Uint8Array, url: string, code: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const png = await pdf.embedPng(await QRCode.toDataURL(url, { margin: 0, scale: 8, errorCorrectionLevel: 'M' }))
  const font = await pdf.embedFont(StandardFonts.HelveticaBold)
  const page = pdf.getPage(0)
  const box = page.getCropBox()
  const size = 40, right = box.x + box.width - 16, top = box.y + box.height - 8
  page.drawRectangle({ x: right - size - 4, y: top - size - 14, width: size + 8, height: size + 16, color: rgb(1, 1, 1) })
  page.drawImage(png, { x: right - size, y: top - size, width: size, height: size })
  const w = font.widthOfTextAtSize(code, 9)
  page.drawText(code, { x: right - size / 2 - w / 2, y: top - size - 10, size: 9, font, color: rgb(0, 0, 0) })
  return pdf.save()
}
