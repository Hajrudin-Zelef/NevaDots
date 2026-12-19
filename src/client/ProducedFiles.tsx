import { useState } from 'react';
import {
  Archive,
  Code2,
  Download,
  Eye,
  FileImage,
  FileText,
  FileType,
  File as FileIcon,
} from 'lucide-react';
import {
  attachmentDownloadUrl,
  fileExtension,
  formatSize,
} from './attachments';
import { FilePreviewModal } from './FilePreviewModal';
import { producedFileAsAttachment, type ProducedFile } from './produced-files';

const ARCHIVE_EXT = /\.(tar|tgz|gz|zip|7z|xz|bz2)$/i;

const CATEGORY_ICON = {
  text: FileText,
  code: Code2,
  image: FileImage,
  pdf: FileType,
  other: FileIcon,
} as const;

/**
 * Cartes des fichiers envoyés par l'agent, sous sa réponse : nom, taille,
 * aperçu (texte, code, image, PDF) et téléchargement direct. Les archives
 * n'ont pas d'aperçu.
 */
export function ProducedFiles({ files }: { files: ProducedFile[] }) {
  const [preview, setPreview] = useState<ProducedFile | null>(null);
  if (!files.length) return null;
  return (
    <div className="produced-files" role="list" aria-label="Fichiers envoyés">
      {files.map((file) => {
        const attachment = producedFileAsAttachment(file);
        const archive = ARCHIVE_EXT.test(file.name);
        const Icon = archive ? Archive : CATEGORY_ICON[attachment.category];
        const ext = fileExtension(file.name);
        return (
          <div className="produced-file" role="listitem" key={file.id}>
            <span className={`file-card-icon ${attachment.category}`}>
              <Icon size={20} aria-hidden="true" />
            </span>
            <span className="produced-file-meta">
              <span className="produced-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="produced-file-size">
                {ext ? `${ext.slice(1).toUpperCase()} · ` : ''}
                {file.size ? formatSize(file.size) : 'Fichier'}
              </span>
            </span>
            {!archive && attachment.category !== 'other' && (
              <button
                type="button"
                className="icon-button"
                aria-label={`Aperçu de ${file.name}`}
                title="Aperçu"
                onClick={() => setPreview(file)}
              >
                <Eye size={16} />
              </button>
            )}
            <a
              className="icon-button"
              href={attachmentDownloadUrl(file.id)}
              download=""
              aria-label={`Télécharger ${file.name}`}
              title="Télécharger"
            >
              <Download size={16} />
            </a>
          </div>
        );
      })}
      {preview && (
        <FilePreviewModal
          attachment={producedFileAsAttachment(preview)}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}
