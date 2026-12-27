import { FileImageIcon, FileSpreadsheetIcon, FileTextIcon, FileIcon as Plain } from 'lucide-react';

export function FileIcon({ name }: { name: string }) {
  const Icon = /\.(jpe?g|png|heic|heif|gif|tiff?|webp)$/i.test(name)
    ? FileImageIcon
    : /\.(csv|xlsx?|numbers)$/i.test(name)
      ? FileSpreadsheetIcon
      : /\.(pdf|docx?|txt|md|rtf|pages|odt|html?)$/i.test(name)
        ? FileTextIcon
        : Plain;
  return <Icon aria-hidden />;
}
