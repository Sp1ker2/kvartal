package orders

import "context"

// Seed fills an empty catalog with demo shops. In an old one only the names are renewed.
func (s *Service) Seed(ctx context.Context) error {
	_, err := s.db.Exec(ctx, `
		INSERT INTO shops (id, name) VALUES (1, 'Пекарня «Скоринка»'), (2, 'Овочі біля дому'), (3, 'Сирна крамниця')
		ON CONFLICT (id) DO UPDATE SET name = excluded.name;
		INSERT INTO products (id, shop_id, name, price, received, on_hand) VALUES
			(101, 1, 'Хліб на заквасці', 24000, 5000, 5000), (102, 1, 'Круассан', 15000, 5000, 5000),
			(103, 1, 'Булочка з корицею', 17000, 5000, 5000), (104, 1, 'Торт «Наполеон»', 189000, 20, 20),
			(201, 2, 'Помідори, 1 кг', 32000, 5000, 5000), (202, 2, 'Яблука, 1 кг', 18000, 5000, 5000),
			(203, 2, 'Зелень, пучок', 9000, 5000, 5000), (204, 2, 'Кавун', 45000, 20, 20),
			(301, 3, 'Бринза, 300 г', 39000, 5000, 5000), (302, 3, 'Бри, 200 г', 54000, 5000, 5000),
			(303, 3, 'Мед, 500 г', 62000, 5000, 5000), (304, 3, 'Сирна тарілка', 149000, 20, 20)
		ON CONFLICT (id) DO UPDATE SET name = excluded.name`)
	return err
}
