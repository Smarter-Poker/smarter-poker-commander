const screens = [
  { x: 168, title: 'WAITING LIST', lines: ['1/2 NLH', '2/5 NLH', 'PLO'], values: ['05', '03', '02'] },
  { x: 346, title: 'TOURNAMENT 1', clock: true },
  { x: 525, title: 'LEADERBOARDS 2', lines: ['01', '02', '03'], values: ['120', '105', '090'] },
  { x: 703, title: 'BBJ AND', secondLine: 'PROMOTIONS' },
];

export default function DisplayWallArtwork({ assetPrefix, className, landing = false }) {
  if (landing) {
    const smallAsset = assetPrefix + '/images/commander/cobalt-edge/displays-approved-480.webp';
    const largeAsset = assetPrefix + '/images/commander/cobalt-edge/displays-approved-960.webp';
    return <div className={className} aria-hidden="true" data-display-wall="" data-landing-approved-wall=""><img src={smallAsset} srcSet={smallAsset + ' 480w, ' + largeAsset + ' 960w'} sizes="(min-width:1100px) 30vw, 47vw" width="960" height="400" alt="" loading="lazy" decoding="async" draggable={false} /></div>;
  }
  return (
    <div className={className} aria-hidden="true" data-display-wall="">
      <img src={`${assetPrefix}/images/commander/cobalt-edge/displays-960.webp`} width="960" height="400" alt="" loading="lazy" decoding="async" draggable={false} />
      <svg viewBox="0 0 960 400" preserveAspectRatio="xMidYMid meet" focusable="false">
      {screens.map(({ x, title, secondLine, clock, lines, values }) => (
        <g key={title} transform={`translate(${x},83)`} data-wall-screen={secondLine ? `${title} ${secondLine}` : title} fontFamily="system-ui, sans-serif">
          <rect width="174" height="104" rx="2" fill="#061b30" fillOpacity=".90" />
          <path d="M1 103h172M10 31h154" stroke="#1054ae" strokeOpacity=".66" />
          <text x="87" y={secondLine ? 46 : 23} textAnchor="middle" fill="#f2f7ff" fontSize="16" fontWeight="800">{title}</text>
          {secondLine && <><text x="87" y="66" textAnchor="middle" fill="#f2f7ff" fontSize="16" fontWeight="800">{secondLine}</text><path d="m76 85 11-9 11 9-11 9z" fill="#1054ae" /></>}
          {clock && <><text x="87" y="71" textAnchor="middle" fill="#f2f7ff" fontSize="29" fontWeight="800">18:42</text><text x="87" y="92" textAnchor="middle" fill="#1054ae" fontSize="12">LEVEL 4</text></>}
          {lines?.map((line, idx) => (
            <g key={line} transform={`translate(0,${42 + idx * 18})`}>
              <rect x="11" width="152" height="15" rx="2" fill="#12395c" />
              <text x="18" y="11" fill="#dbeeff" fontSize="10" fontWeight="700">{line}</text>
              <text x="157" y="11" textAnchor="end" fill="#1054ae" fontSize="10" fontWeight="700">{values[idx]}</text>
            </g>
          ))}
        </g>
      ))}
      </svg>
    </div>
  );
}
