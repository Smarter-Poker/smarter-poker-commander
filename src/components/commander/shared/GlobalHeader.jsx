import dynamic from 'next/dynamic';

export default dynamic(() => import('./ApprovedWorldHubHeader'), {
  ssr: true,
  loading: () => (
    <div className="commander-global-header-loading" role="status" aria-label="Loading Navigation">
      Smarter<span>.Poker</span>
    </div>
  ),
});
