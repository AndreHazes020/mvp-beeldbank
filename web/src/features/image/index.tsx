// A stand-in from the foundation task: the image page feature (Task B7) replaces this file.
// App always draws this component, in a place that covers the map, the search field, the list
// and the time bar; the place takes no room while the component draws nothing. Keep the default
// export.
import { useApp } from '../../store/store.ts';

export default function ImagePage() {
  const imageId = useApp((s) => s.imageId);
  if (imageId === null) return null;
  return (
    <div className="slot-name" data-feature="image">
      image
    </div>
  );
}
