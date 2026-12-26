import AetherMark from './AetherMark';

interface LogoProps {
  showText?: boolean;
  showSubtitle?: boolean;
}

export default function Logo({ showText = true, showSubtitle = true }: LogoProps) {
  return (
    <div className="brand">
      <AetherMark size={36} title="Aether Link logo" />
      {showText && (
        <span>
          <strong>Aether Link</strong>
          {showSubtitle && <small>Document Workspace</small>}
        </span>
      )}
    </div>
  );
}
