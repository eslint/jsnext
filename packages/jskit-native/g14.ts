class G<T> {
	v!: T;
	constructor(x?: T) {}
	m(): T {
		return this.v;
	}
	static of<U>(u: U): G<U> {
		return new G<U>();
	}
}
declare const s: string;
declare const n: number;
declare const lit: "a";
new G();
new G().v;
new G(1);
new G(1).v;
new G("a").m();
new G(s);
new G(s).v;
new G(lit);
new G(lit).v;
class P<A, B = A[]> {
	constructor(
		public a: A,
		public b?: B,
	) {}
}
new P(s);
new P(s).a;
new P(s).b;
new P(s, n);
new P(s, n).b;
class N<T> {
	v!: T;
	n = 1;
}
new N();
new N().v;
new N().n;
class H<T> extends G<T[]> {}
new H();
new H().v;
new H(s).m;
class D<T = string, U extends number = number> {
	t!: T;
	u!: U;
}
new D().t;
new D().u;
new D();
class O<T> {
	constructor(x: T);
	constructor(x: T, y: T);
	constructor(x: T, y?: T) {}
	v!: T;
}
new O(s).v;
new O(s);
class W<T> {
	constructor(xs: T[], f: () => T) {}
	v!: T;
}
new W([s], () => s).v;
new W([s], () => n).v;
new W([1], () => 2);
const g = new G(n);
g.v;
g.m();
const g2 = new G();
g2;
class NG {
	x = 1;
}
new NG();
new NG().x;
