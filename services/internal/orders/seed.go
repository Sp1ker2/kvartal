package orders

import "context"

// Seed fills an empty catalog with demo shops.
func (s *Service) Seed(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		INSERT INTO shops (id, name) VALUES (1, 'Пекарня «Корка»'), (2, 'Овощи у дома'), (3, 'Сырная лавка') ON CONFLICT DO NOTHING;
		INSERT INTO products (id, shop_id, name, price, received, on_hand) VALUES
			(101, 1, 'Хлеб на закваске', 24000, 5000, 5000), (102, 1, 'Круассан', 15000, 5000, 5000),
			(103, 1, 'Булочка с корицей', 17000, 5000, 5000), (104, 1, 'Торт «Наполеон»', 189000, 20, 20),
			(201, 2, 'Помидоры, 1 кг', 32000, 5000, 5000), (202, 2, 'Яблоки, 1 кг', 18000, 5000, 5000),
			(203, 2, 'Зелень, пучок', 9000, 5000, 5000), (204, 2, 'Арбуз', 45000, 20, 20),
			(301, 3, 'Сулугуни, 300 г', 39000, 5000, 5000), (302, 3, 'Бри, 200 г', 54000, 5000, 5000),
			(303, 3, 'Мёд, 500 г', 62000, 5000, 5000), (304, 3, 'Сырная тарелка', 149000, 20, 20)
		ON CONFLICT DO NOTHING`)
	return err
}
