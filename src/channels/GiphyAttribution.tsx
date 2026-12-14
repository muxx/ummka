// GIPHY asks apps using its API to show its approved "Powered By GIPHY" mark:
// https://developers.giphy.com/docs/api/#attribution
// The file is GIPHY's own, unchanged, from the archive that page links to
// (Static Logos/Small/Light Backgrounds/PoweredBy_200px-White_HorizLogo.png).
// Its opaque band reads on light and dark themes. Never redraw the mark.
import mark from "./giphy-attribution/powered-by-giphy.png?no-inline";

export function GiphyAttribution({ label }: { label: string }) {
  return (
    <p className="composer-gif-picker__attribution">
      <img
        className="composer-gif-picker__attribution-mark"
        src={mark}
        alt={label}
        width={200}
        height={42}
      />
    </p>
  );
}
