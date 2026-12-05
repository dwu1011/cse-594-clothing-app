interface ClothingPanelProps {
  imageBase64?: string | null
  productName?: string | null
}

export function ClothingPanel({ imageBase64, productName }: ClothingPanelProps) {
  if (imageBase64) {
    return (
      <div className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Clothing Item</h2>
        <div className="relative bg-gray-50 border-2 border-gray-200 rounded-xl overflow-hidden h-44">
          <img
            src={imageBase64}
            alt={productName ?? 'Clothing item'}
            className="w-full h-full object-cover"
          />
          {productName && (
            <div className="absolute bottom-0 left-0 right-0 bg-black/40 text-white text-xs px-2 py-1 truncate">
              {productName}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Clothing Item</h2>
      <div className="bg-gray-50 border-2 border-dashed border-gray-200 rounded-xl flex flex-col items-center justify-center h-44 gap-2 text-gray-400">
        <svg xmlns="http://www.w3.org/2000/svg" className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 7l-3 3 3 3V7zm10 0v6l3-3-3-3zM5 5l2 2m10-2l-2 2M5 19l2-2m10 2l-2-2M12 3v18" />
        </svg>
        <p className="text-xs text-center px-4">
          Click <span className="font-semibold text-indigo-500">"Try On"</span> on any product page
        </p>
      </div>
    </div>
  )
}
