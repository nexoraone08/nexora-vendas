// Cadastro básico de produtos do NEXORA VENDAS (v4).
// Nome, descrição e preço de venda. Sem controle de estoque (fica para depois).
// A exclusão é bloqueada quando o produto já foi usado numa venda.

import { useEffect, useState } from 'react';
import {
  loadProducts,
  saveProducts,
  roundMoney,
  money,
  enqueueSyncOperation,
  type Product,
} from './nexoraData';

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

const fieldStyle = {
  width: '100%',
  padding: 11,
  border: '1px solid #d5d9e2',
  borderRadius: 8,
  marginTop: 6,
  marginBottom: 14,
  boxSizing: 'border-box' as const,
};

function productUsedInSales(product: Product): number {
  try {
    const sales = JSON.parse(
      localStorage.getItem('nexora-sales') || '[]'
    ) as SaleRef[];
    const name = product.name.trim().toLowerCase();
    return sales.filter(
      (sale) =>
        sale.productId === product.id ||
        (sale.description || '').trim().toLowerCase() === name
    ).length;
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
      alert('Informe o nome do produto.');
      return;
    }
    const price = roundMoney(Number(priceText));
    if (!Number.isFinite(price) || price <= 0) {
      alert('Informe um preço de venda válido, maior que zero.');
      return;
    }

    const normalized: Product = {
      ...form,
      name: form.name.trim(),
      description: form.description.trim(),
      price,
    };

    if (editing) {
      setProducts(products.map((p) => (p.id === form.id ? normalized : p)));
      enqueueSyncOperation('produto', 'editar', normalized.id, normalized.name);
    } else {
      const created = { ...normalized, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      setProducts([...products, created]);
      enqueueSyncOperation('produto', 'criar', created.id, created.name);
    }

    setForm(emptyProduct);
    setPriceText('');
    setEditing(false);
  }

  function editProduct(product: Product) {
    setForm(product);
    setPriceText(String(product.price).replace('.', ','));
    setEditing(true);
  }

  function deleteProduct(product: Product) {
    const used = productUsedInSales(product);
    if (used > 0) {
      alert(
        `Não é possível excluir "${product.name}": ele já foi usado em ${used} venda(s).\n\n` +
          'Excluir o produto apagaria a referência dessas vendas. ' +
          'Se precisar, edite o nome, a descrição ou o preço em vez de excluí-lo.'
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
    <div>
      <section style={{ background: '#fff', padding: 22, borderRadius: 12, marginBottom: 22 }}>
        <h2>{editing ? 'Editar produto' : 'Cadastrar produto'}</h2>
        <p style={{ color: '#64748b', marginBottom: 16 }}>
          Cadastro básico: nome, descrição e preço de venda. O produto aparece
          na Nova venda para preencher a descrição e o preço automaticamente.
        </p>

        <label>Nome do produto *</label>
        <input
          style={fieldStyle}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          placeholder="Ex.: Camisa polo"
        />

        <label>Descrição</label>
        <textarea
          style={fieldStyle}
          rows={2}
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
          placeholder="Detalhes do produto (opcional)"
        />

        <label>Preço de venda (R$) *</label>
        <input
          style={fieldStyle}
          type="number"
          min="0.01"
          step="0.01"
          value={priceText}
          onChange={(e) => setPriceText(e.target.value)}
          placeholder="0,00"
        />

        <button className="new-sale" onClick={saveProduct}>
          {editing ? 'Salvar alterações' : 'Cadastrar produto'}
        </button>

        {editing && (
          <button
            onClick={() => {
              setForm(emptyProduct);
              setPriceText('');
              setEditing(false);
            }}
            style={{ marginLeft: 10, padding: 11, cursor: 'pointer' }}
          >
            Cancelar
          </button>
        )}
      </section>

      <section style={{ background: '#fff', padding: 22, borderRadius: 12 }}>
        <h2>Produtos cadastrados ({products.length})</h2>

        <input
          style={fieldStyle}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Pesquisar por nome ou descrição..."
        />

        {filtered.length === 0 ? (
          <p>
            Nenhum produto encontrado. Cadastre o primeiro produto acima para
            usá-lo na Nova venda.
          </p>
        ) : (
          filtered.map((product) => (
            <div
              key={product.id}
              style={{
                borderTop: '1px solid #e5e7eb',
                padding: '16px 0',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <strong>{product.name}</strong>
                {product.description && <p style={{ color: '#64748b' }}>{product.description}</p>}
                <p>
                  Preço: <strong>{money(product.price)}</strong>
                </p>
              </div>
              <div>
                <button onClick={() => editProduct(product)}>Editar</button>
                <button
                  onClick={() => deleteProduct(product)}
                  style={{ marginLeft: 8 }}
                >
                  Excluir
                </button>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

export default Products;
