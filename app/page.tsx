'use client'

import dynamic from 'next/dynamic'
import { useEffect } from 'react'
import Hud from '@/components/ui/Hud'
import { startLiveData } from '@/lib/data'

const GlobeCanvas = dynamic(() => import('@/components/globe/GlobeCanvas'), { ssr: false })

export default function Home() {
  useEffect(() => startLiveData(), [])

  return (
    <main className="fixed inset-0 overflow-hidden">
      <GlobeCanvas />
      <Hud />
    </main>
  )
}
