export type McTextColorId =
  | 'white'
  | 'yellow'
  | 'gold'
  | 'red'
  | 'dark_red'
  | 'light_purple'
  | 'dark_purple'
  | 'blue'
  | 'dark_blue'
  | 'aqua'
  | 'dark_aqua'
  | 'green'
  | 'dark_green'
  | 'gray'
  | 'dark_gray'
  | 'black';

export interface McTextColorOption {
  id: McTextColorId;
  labelTh: string;
  hex: string;
}

export const MC_TEXT_COLORS: ReadonlyArray<McTextColorOption> = [
  { id: 'white', labelTh: 'ขาว', hex: '#ffffff' },
  { id: 'yellow', labelTh: 'เหลือง', hex: '#ffff55' },
  { id: 'gold', labelTh: 'ทอง', hex: '#ffaa00' },
  { id: 'red', labelTh: 'แดง', hex: '#ff5555' },
  { id: 'dark_red', labelTh: 'แดงเข้ม', hex: '#aa0000' },
  { id: 'light_purple', labelTh: 'ม่วงสว่าง', hex: '#ff55ff' },
  { id: 'dark_purple', labelTh: 'ม่วงเข้ม', hex: '#aa00aa' },
  { id: 'blue', labelTh: 'น้ำเงิน', hex: '#5555ff' },
  { id: 'dark_blue', labelTh: 'น้ำเงินเข้ม', hex: '#0000aa' },
  { id: 'aqua', labelTh: 'ฟ้า', hex: '#55ffff' },
  { id: 'dark_aqua', labelTh: 'ฟ้าเข้ม', hex: '#00aaaa' },
  { id: 'green', labelTh: 'เขียว', hex: '#55ff55' },
  { id: 'dark_green', labelTh: 'เขียวเข้ม', hex: '#00aa00' },
  { id: 'gray', labelTh: 'เทาอ่อน', hex: '#aaaaaa' },
  { id: 'dark_gray', labelTh: 'เทาเข้ม', hex: '#555555' },
  { id: 'black', labelTh: 'ดำ', hex: '#1a1a1a' },
];
