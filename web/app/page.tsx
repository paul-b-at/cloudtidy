'use client';
import dynamic from 'next/dynamic';

// Only in the browser: the page has nothing to show before it has talked to the server.
const App = dynamic(() => import('@/components/app'), { ssr: false });
export default function Page() {
  return <App />;
}
