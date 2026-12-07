# Product catalog

Products listed in `products.json`, with their photos in `images/`, are added to the
marketplace's own store (Dynamic Mall Official) automatically when the site starts.

- Each product is added once, matched by its name. Change prices, stock or photos later in
  Admin › Products; restarting the site never overwrites your edits.
- The first photo is the main one; up to 5 more become the product's gallery.
- Photos: JPG, PNG or WebP, square works best, under 3 MB each.

See the field list at the top of `src/catalog-import.js`.
