import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Alert, Loading } from '../components/ui';
import type { Book } from '../types';

/**
 * Opens a product's edit page from its code (SKU). A laptop's "Edit on website" links here,
 * because a product's id on a laptop is not its id on the website.
 */
export default function ProductBySkuPage() {
  const { sku = '' } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get<Pick<Book, 'id'>>(`/api/books/by-sku/${encodeURIComponent(sku)}`)
      .then((found) => live && navigate(`/products/${found.id}/edit`, { replace: true }))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not look up the product.'));
    return () => {
      live = false;
    };
  }, [sku, navigate]);

  if (!error) return <Loading />;
  return (
    <div className="space-y-3">
      <Alert tone="amber">{error}</Alert>
      <Link to="/products" className="text-sm text-primary underline">Go to Products</Link>
    </div>
  );
}
