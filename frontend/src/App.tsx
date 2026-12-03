import { RouterProvider } from 'react-router-dom';
import { router } from './router';
import { trackCanonical } from './lib/canonical';

trackCanonical(router);

export default function App() {
  return <RouterProvider router={router} />;
}
