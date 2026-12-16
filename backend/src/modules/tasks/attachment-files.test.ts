import { describe, expect, it } from 'vitest';
import { cleanFileName, detectAttachmentType } from './attachment-files.js';

describe('detectAttachmentType', () => {
  it('knows PDF, PNG and JPG by their first bytes', () => {
    expect(detectAttachmentType(Buffer.from('%PDF-1.7\n...'))).toBe('application/pdf');
    expect(detectAttachmentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(
      'image/png',
    );
    expect(detectAttachmentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe('image/jpeg');
  });

  it('refuses anything else, whatever it is called', () => {
    expect(detectAttachmentType(Buffer.from('<html><script>'))).toBeNull();
    expect(detectAttachmentType(Buffer.from('PK\u0003\u0004 docx'))).toBeNull();
    expect(detectAttachmentType(Buffer.alloc(0))).toBeNull();
  });
});

describe('cleanFileName', () => {
  it('keeps a good name', () => {
    expect(cleanFileName('Q4 data snapshot.png', 'image/png')).toBe('Q4 data snapshot.png');
    expect(cleanFileName('photo.JPEG', 'image/jpeg')).toBe('photo.jpeg');
  });

  it('drops folders and odd characters, and gives the right extension', () => {
    expect(cleanFileName('C:\\Users\\x\\Safe sleep "handout"', 'application/pdf')).toBe('Safe sleep handout.pdf');
    expect(cleanFileName('../../etc/passwd', 'application/pdf')).toBe('passwd.pdf');
    expect(cleanFileName('report.exe', 'application/pdf')).toBe('report.exe.pdf');
    expect(cleanFileName('', 'image/png')).toBe('file.png');
  });

  it('caps the length at 120 characters', () => {
    const name = cleanFileName(`${'a'.repeat(300)}.pdf`, 'application/pdf');
    expect(name.length).toBe(120);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});
