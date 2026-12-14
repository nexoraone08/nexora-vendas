// Cadastro básico de produtos do NEXORA VENDAS (v4).
// Nome, descrição e preço de venda. Sem controle de estoque (fica para depois).
// A exclusão é bloqueada quando o produto já foi usado numa venda.

import { useEffect, useState } from 'react';
import {
  loadProducts,
  saveProducts,
  roundMoney,
  parseDecimalInput,
  formatDecimalInput,
  money,
  enqueueSyncOperation,
  readStorage,
  type Product,
} from './nexoraData';
import { showToast } from './components/Toast';

type SaleRef = {
  productId?: string;
  description: string;
};

const emptyProduct: Product = {
  id: '',
  name: '',
  description: '',
  price: 0,
  createdAt: '',
};

function productUsedInSales(product: Product): number {
  try {
    const sales = readStorage<SaleRef[]>('nexora-sales', []);
    const orders = readStorage<SaleRef[]>('nexora-orders', []);
    const name = product.name.trim().toLowerCase();
    const inSales = sales.filter(
      (sale) =>
        sale.productId === product.id ||
        (sale.description || '').trim().toLowerCase() === name
    ).length;
    const inOrders = orders.filter((order) => order.productId === product.id).length;
    return inSales + inOrders;
  } catch {
    return 0;
  }
}

function Products() {
  const [products, setProducts] = useState<Product[]>(() => loadProducts());
  const [form, setForm] = useState<Product>(emptyProduct);
  const [priceText, setPriceText] = useState('');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    saveProducts(products);
  }, [products]);

  function saveProduct() {
    if (!form.name.trim()) {
      showToast('Informe o nome do produto.', 'error');
      return;
    }
    const price = roundMoney(parseDecimalInput(priceText));
    if (!Number.isFinite(price) || price <= 0) {
      showToast('Informe um preço de venda válido, maior que zero.', 'error');
      return;
    }

    const normalized: Product = {
      ...form,
      name: form.name.trim(),
      description: form.description.trim(),
      price,
      updatedAt: new Date().toISOString(),
    };

    if (editing) {
      setProducts(products.map((p) => (p.id === form.id ? normalized : p)));
      enqueueSyncOperation('produto', 'editar', normalized.id, normalized.name);
    } else {
      const created = { ...normalized, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      setProducts([...products, created]);
      enqueueSyncOperation('produto', 'criar', created.id, created.name);
    }

    setForm(emptyProduct);
    setPriceText('');
    setEditing(false);
  }

  function editProduct(product: Product) {
    setForm(product);
    setPriceText(formatDecimalInput(product.price));
    setEditing(true);
  }

  function deleteProduct(product: Product) {
    const used = productUsedInSales(product);
    if (used > 0) {
      showToast(
        `Não é possível excluir "${product.name}": ele já foi usado em ${used} venda(s)/encomenda(s). ` +
          'Excluir o produto apagaria a referência dessas vendas. ' +
          'Se precisar, edite o nome, a descrição ou o preço em vez de excluí-lo.',
        'error'
      );
      return;
    }
    if (confirm(`Deseja realmente excluir o produto "${product.name}"?`)) {
      setProducts(products.filter((p) => p.id !== product.id));
      enqueueSyncOperation('produto', 'excluir', product.id, product.name);
      if (form.id === product.id) {
        setForm(emptyProduct);
        setPriceText('');
        setEditing(false);
      }
    }
  }

  const filtered = products.filter((p) =>
    (p.name + ' ' + p.description)
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  return (
    <div className="nx-page">
      <h2 className="nx-page-title">Produtos</h2>
      <p className="nx-page-sub">
        Cadastro básico: nome, descrição e preço de venda. O produto aparece
        na Nova venda para preencher a descrição e o preço automaticamente.
      </p>

      <section className="nx-section">
        <h3 className="nx-section-title">{editing ? 'Editar produto' : 'Cadastrar produto'}</h3>

        <div className="nx-form-grid">
          <div>
            <label className="nx-label" htmlFor="product-name">Nome do produto *</label>
            <input
              id="product-name"
              className="nx-input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Ex.: Camisa polo"
            />
          </div>

          <div>
            <label className="nx-label" htmlFor="product-price">Preço de venda (R$) *</label>
            <input
              id="product-price"
              className="nx-input"
              type="text"
              inputMode="decimal"
              value={priceText}
              onChange={(e) => setPriceText(e.target.value)}
              placeholder="0,00"
            />
          </div>

          <div>
            <label className="nx-label" htmlFor="product-description">Descrição</label>
            <textarea
              id="product-description"
              className="nx-input"
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Detalhes do produto (opcional)"
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="nx-btn nx-btn-primary" onClick={saveProduct}>
            {editing ? 'Salvar alterações' : 'Cadastrar produto'}
          </button>

          {editing && (
            <button
              className="nx-btn nx-btn-ghost"
              onClick={() => {
                setForm(emptyProduct);
                setPriceText('');
                setEditing(false);
              }}
            >
              Cancelar
            </button>
          )}
        </div>
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Produtos cadastrados ({products.length})</h3>

        <input
          className="nx-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Pesquisar por nome ou descrição..."
          aria-label="Pesquisar produtos"
        />

        {filtered.length === 0 ? (
          <p className="nx-muted">
            Nenhum produto encontrado. Cadastre o primeiro produto acima para
            usá-lo na Nova venda.
          </p>
        ) : (
          <div className="nx-list">
            {filtered.map((product) => (
              <div key={product.id} className="nx-list-item">
                <div style={{ flex: 1, minWidth: 180 }}>
                  <strong>{product.name}</strong>
                  {product.description && <p className="nx-muted">{product.description}</p>}
                  <p>
                    Preço: <span className="nx-strong">{money(product.price)}</span>
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => editProduct(product)}>Editar</button>
                  <button
                    className="nx-btn nx-btn-danger nx-btn-sm"
                    onClick={() => deleteProduct(product)}
                  >
                    Excluir
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default Products;
