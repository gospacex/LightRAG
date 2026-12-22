import { useCamera, useSigma } from '@react-sigma/core'
import { useCallback, useState } from 'react'
import Button from '@/components/ui/Button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/Popover'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/Command'
import { controlButtonVariant } from '@/lib/constants'
import {
  SlidersHorizontalIcon,
  ZoomInIcon,
  ZoomOutIcon,
  FullscreenIcon,
  RotateCwIcon,
  RotateCcwIcon
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

/**
 * View controls for the graph viewer.
 *
 * Progressive disclosure: the five zoom/rotate/reset actions used to sit as
 * five bare icon buttons in the control column. They now live behind a single
 * trigger button whose popover lists them (zoom in, zoom out, rotate
 * clockwise/counter-clockwise, reset view), reusing the zoomIn/zoomOut/reset
 * camera callbacks. The visible column shrinks from 6 view buttons to 2
 * (this trigger + full screen).
 */
const ZoomControl = () => {
  const { zoomIn, zoomOut, reset } = useCamera({ duration: 200, factor: 1.5 })
  const sigma = useSigma()
  const { t } = useTranslation()
  const [opened, setOpened] = useState<boolean>(false)

  const handleZoomIn = useCallback(() => zoomIn(), [zoomIn])
  const handleZoomOut = useCallback(() => zoomOut(), [zoomOut])
  const handleResetZoom = useCallback(() => {
    if (!sigma) return

    try {
      // First clear any custom bounding box and refresh
      sigma.setCustomBBox(null)
      sigma.refresh()

      // Get graph after refresh
      const graph = sigma.getGraph()

      // Check if graph has nodes before accessing them
      if (!graph?.order || graph.nodes().length === 0) {
        // Use reset() for empty graph case
        reset()
        return
      }

      sigma.getCamera().animate(
        { x: 0.5, y: 0.5, ratio: 1.1 },
        { duration: 1000 }
      )
    } catch (error) {
      console.error('Error resetting zoom:', error)
      // Use reset() as fallback on error
      reset()
    }
  }, [sigma, reset])

  const handleRotate = useCallback(() => {
    if (!sigma) return

    const camera = sigma.getCamera()
    const currentAngle = camera.angle
    const newAngle = currentAngle + Math.PI / 8

    camera.animate(
      { angle: newAngle },
      { duration: 200 }
    )
  }, [sigma])

  const handleRotateCounterClockwise = useCallback(() => {
    if (!sigma) return

    const camera = sigma.getCamera()
    const currentAngle = camera.angle
    const newAngle = currentAngle - Math.PI / 8

    camera.animate(
      { angle: newAngle },
      { duration: 200 }
    )
  }, [sigma])

  return (
    <Popover open={opened} onOpenChange={setOpened}>
      <PopoverTrigger asChild>
        <Button
          variant={controlButtonVariant}
          tooltip={t('graphPanel.sideBar.zoomControl.viewControls')}
          size="icon"
        >
          <SlidersHorizontalIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        collisionPadding={5}
        sticky="always"
        className="min-w-auto p-1"
      >
        <Command>
          <CommandList>
            <CommandGroup>
              <CommandItem
                onSelect={handleZoomIn}
                className="cursor-pointer text-xs"
              >
                <ZoomInIcon />
                {t('graphPanel.sideBar.zoomControl.zoomIn')}
              </CommandItem>
              <CommandItem
                onSelect={handleZoomOut}
                className="cursor-pointer text-xs"
              >
                <ZoomOutIcon />
                {t('graphPanel.sideBar.zoomControl.zoomOut')}
              </CommandItem>
              <CommandItem
                onSelect={handleRotate}
                className="cursor-pointer text-xs"
              >
                <RotateCwIcon />
                {t('graphPanel.sideBar.zoomControl.rotateCamera')}
              </CommandItem>
              <CommandItem
                onSelect={handleRotateCounterClockwise}
                className="cursor-pointer text-xs"
              >
                <RotateCcwIcon />
                {t('graphPanel.sideBar.zoomControl.rotateCameraCounterClockwise')}
              </CommandItem>
              <CommandItem
                onSelect={handleResetZoom}
                className="cursor-pointer text-xs"
              >
                <FullscreenIcon />
                {t('graphPanel.sideBar.zoomControl.resetZoom')}
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export default ZoomControl
