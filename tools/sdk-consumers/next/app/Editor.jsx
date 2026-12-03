'use client';
import dynamic from 'next/dynamic';

const Demo = dynamic(() => import('./Demo.jsx'), { ssr: false });

export default function Editor() {
  return <Demo />;
}
